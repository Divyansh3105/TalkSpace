import FriendRequest from "../Models/FriendRequest.js";
import User from "../Models/User.js";
import { closeDirectChannel, upsertStreamUser } from "../lib/stream.js";

export async function getAvatar(req, res) {
  try {
    const user = await User.findById(req.params.id).select("+avatarData +avatarType");
    if (!user?.avatarData) return res.sendStatus(404);

    res.set({
      "Content-Type": user.avatarType,
      "X-Content-Type-Options": "nosniff",
      // URL carries ?v=<timestamp>, so a new upload gets a new URL
      "Cache-Control": "public, max-age=31536000, immutable",
    });
    res.send(user.avatarData);
  } catch (error) {
    console.error("Error in getAvatar controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function getRecommendedUsers(req, res) {
  try {
    const currentUserId = req.user._id;
    const currentUser = req.user;

    const friendIds = currentUser.friends || [];
    const excludeIds = [currentUserId, ...friendIds];

    const baseFilter = {
      _id: { $nin: excludeIds },
      isOnboarded: true,
    };

    // Aggregates skip the schema's select: false, so whitelist what other users may see
    const publicFields = { $project: { fullName: 1, profilePic: 1, bio: 1, location: 1 } };

    let recommendedUsers = [];

    // 1. Try to find up to 6 random users from the same location (city)
    if (currentUser.location) {
      recommendedUsers = await User.aggregate([
        { $match: { ...baseFilter, location: currentUser.location } },
        { $sample: { size: 6 } },
        publicFields,
      ]);
    }

    // 2. If we don't have 6 users yet, fill the rest with random users from other locations
    if (recommendedUsers.length < 6) {
      const remainingCount = 6 - recommendedUsers.length;
      const foundIds = recommendedUsers.map((u) => u._id);

      const fallbackFilter = {
        _id: { $nin: [...excludeIds, ...foundIds] },
        isOnboarded: true,
      };

      const additionalUsers = await User.aggregate([
        { $match: fallbackFilter },
        { $sample: { size: remainingCount } },
        publicFields,
      ]);

      recommendedUsers = [...recommendedUsers, ...additionalUsers];
    }

    res.status(200).json(recommendedUsers);
  } catch (error) {
    console.error("Error in getRecommendedUsers controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function getMyFriends(req, res) {
  try {
    const user = await User.findById(req.user.id)
      .select("friends")
      .populate("friends", "fullName profilePic");

    res.status(200).json(user.friends);
  } catch (error) {
    console.error("Error in getMyFriends controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function sendFriendRequest(req, res) {
  try {
    const myId = req.user.id;
    const { id: recipientId } = req.params;

    // Prevent sending friend request to self
    if (myId === recipientId) {
      return res
        .status(400)
        .json({ message: "Cannot send friend request to yourself" });
    }

    // check if recipient exists
    const recipient = await User.findById(recipientId);
    if (!recipient) {
      return res.status(404).json({ message: "Recipient user not found" });
    }

    // check if they are already friends
    if (recipient.friends.includes(myId)) {
      return res.status(400).json({ message: "You are already friends" });
    }

    // check if a friend request has already been sent
    const existingRequest = await FriendRequest.findOne({
      $or: [
        { sender: myId, recipient: recipientId },
        { sender: recipientId, recipient: myId },
      ],
    });

    if (existingRequest) {
      if (existingRequest.status === "pending") {
        return res
          .status(400)
          .json({ message: "Friend request already pending" });
      } else if (existingRequest.status === "accepted") {
        return res.status(400).json({ message: "You are already friends" });
      }
    }

    // create a new friend request
    const friendRequest = await FriendRequest.create({
      sender: myId,
      recipient: recipientId,
    });

    res.status(201).json(friendRequest);
  } catch (error) {
    // A concurrent duplicate (e.g. double click) slipped past the check above
    if (error.code === 11000) {
      return res.status(400).json({ message: "Friend request already pending" });
    }
    console.error("Error in sendFriendRequest controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function acceptFriendRequest(req, res) {
  try {
    const { id: requestId } = req.params;
    const friendRequest = await FriendRequest.findById(requestId);
    if (!friendRequest) {
      return res.status(404).json({ message: "Friend request not found" });
    }

    // verify the current user is the recipient of the friend request
    if (friendRequest.recipient.toString() !== req.user.id) {
      return res.status(403).json({
        message: "You are not authorized to accept this friend request",
      });
    }

    // update the friend request status to accepted
    friendRequest.status = "accepted";
    await friendRequest.save();

    // add each user to the other's friends list
    // use $addToSet to avoid duplicates in case of multiple friend requests
    await User.findByIdAndUpdate(friendRequest.sender, {
      $addToSet: { friends: friendRequest.recipient },
    });

    await User.findByIdAndUpdate(friendRequest.recipient, {
      $addToSet: { friends: friendRequest.sender },
    });

    res.status(200).json({ message: "Friend request accepted" });
  } catch (error) {
    console.error("Error in acceptFriendRequest controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function getFriendRequest(req, res) {
  try {
    // fetch incoming friend requests where the current user is the recipient and status is pending
    const incomingReqs = await FriendRequest.find({
      recipient: req.user.id,
      status: "pending",
    }).populate("sender", "fullName profilePic");

    // "X accepted your request" → shown to the sender, not the recipient
    const acceptedReqs = await FriendRequest.find({
      sender: req.user.id,
      status: "accepted",
    }).populate("recipient", "fullName profilePic");

    // return the list of incoming friend requests
    res.status(200).json({ incomingReqs, acceptedReqs });
  } catch (error) {
    console.error("Error in getFriendRequest controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function getOutgoingFriendRequests(req, res) {
  try {
    // fetch outgoing friend requests where the current user is the sender and status is pending
    const outgoingReqs = await FriendRequest.find({
      sender: req.user.id,
      status: "pending",
    }).populate("recipient", "fullName profilePic");

    res.status(200).json(outgoingReqs);
  } catch (error) {
    console.error(
      "Error in getOutgoingFriendRequests controller:",
      error.message,
    );
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function declineFriendRequest(req, res) {
  try {
    const { id: requestId } = req.params;
    const friendRequest = await FriendRequest.findById(requestId);

    if (!friendRequest) {
      return res.status(404).json({ message: "Friend request not found" });
    }

    // Both the sender (cancelling) and recipient (declining) may delete it
    const isInvolved =
      friendRequest.recipient.toString() === req.user.id ||
      friendRequest.sender.toString() === req.user.id;

    if (!isInvolved) {
      return res.status(403).json({
        message: "You are not authorized to remove this friend request",
      });
    }

    await FriendRequest.findByIdAndDelete(requestId);

    res.status(200).json({ message: "Friend request removed" });
  } catch (error) {
    console.error("Error in declineFriendRequest controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}


export async function updateProfile(req, res) {
  try {
    const { fullName, bio, location, profileImage } = req.body;
    const userId = req.user.id;

    // Check if user exists
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Prepare fields to update. Only update if provided in the body layer.
    const updateData = {};
    if (fullName !== undefined) updateData.fullName = fullName;
    if (bio !== undefined) updateData.bio = bio;
    if (location !== undefined) updateData.location = location;
    if (profileImage !== undefined) {
      // profileImage is a data URL (format checked by updateProfileSchema).
      // Store the bytes and point profilePic at the avatar endpoint; ?v busts caches.
      const [, contentType, base64] = profileImage.match(/^data:([^;]+);base64,(.+)$/);
      updateData.avatarData = Buffer.from(base64, "base64");
      updateData.avatarType = contentType;
      updateData.profilePic = `${req.protocol}://${req.get("host")}/api/users/${userId}/avatar?v=${Date.now()}`;
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateData },
      { returnDocument: "after", runValidators: true },
    ).select("-password -__v");

    // Keep chat/video in sync with the new name and avatar
    await upsertStreamUser({
      id: updatedUser._id.toString(),
      name: updatedUser.fullName,
      image: updatedUser.profilePic,
    });

    res.status(200).json(updatedUser);
  } catch (error) {
    console.error("Error in updateProfile controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}

export async function removeFriend(req, res) {
  try {
    const myId = req.user.id;
    const { id: friendId } = req.params;

    if (myId === friendId) {
      return res.status(400).json({ message: "Cannot unfriend yourself" });
    }

    // Remove each user from the other's friends list, and drop the old
    // accepted request so sendFriendRequest doesn't block re-friending
    await Promise.all([
      User.findByIdAndUpdate(myId, { $pull: { friends: friendId } }),
      User.findByIdAndUpdate(friendId, { $pull: { friends: myId } }),
      FriendRequest.deleteMany({
        $or: [
          { sender: myId, recipient: friendId },
          { sender: friendId, recipient: myId },
        ],
      }),
    ]);

    // Not friends any more, so neither may post in their chat. Fails if they never chatted
    // (no channel); the unfriend has already happened, so only log it.
    await closeDirectChannel(myId, friendId).catch((error) =>
      console.error("Could not close the chat channel:", error.message),
    );

    res.status(200).json({ message: "Friend removed successfully" });
  } catch (error) {
    console.error("Error in removeFriend controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
}
