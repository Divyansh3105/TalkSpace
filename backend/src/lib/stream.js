import { StreamClient } from "@stream-io/node-sdk";
import jwt from "jsonwebtoken";

const apiKey = process.env.STREAM_API_KEY;
const apiSecret = process.env.STREAM_API_SECRET;

if (!apiKey || !apiSecret) {
  console.error("Stream API key and secret are required");
}

// Exported so tests can stub its methods
export const streamClient = new StreamClient(apiKey, apiSecret);

// Both throw on failure; callers turn that into a 500 rather than carrying on half-synced
export const upsertStreamUser = async (userData) => {
  await streamClient.upsertUsers([userData]);
  return userData;
};

// Signed like stream-chat's createToken: user_id only, no expiry and no iat. The node SDK stamps
// iat from this machine's clock, and Stream rejects the token if that clock runs a few seconds fast.
export const generateStreamToken = (userId) =>
  jwt.sign({ user_id: userId.toString() }, apiSecret, { algorithm: "HS256", noTimestamp: true });

// One "messaging" channel per pair, same id whoever opens it
const directChannel = (a, b) =>
  streamClient.chat.channel("messaging", [String(a), String(b)].sort().join("-"));

// Only the server creates 1:1 channels, after checking the two are friends.
// add_members re-adds a pair who unfriended and became friends again.
export const openDirectChannel = async (me, other) => {
  const members = [String(me), String(other)];
  const channel = directChannel(me, other);
  await channel.getOrCreate({
    data: { members: members.map((user_id) => ({ user_id })), created_by_id: String(me) },
  });
  await channel.update({ add_members: members.map((user_id) => ({ user_id })) });
  return channel.id;
};

// Unfriending takes both out of their channel, so the history stays but neither can post
export const closeDirectChannel = async (a, b) => {
  await directChannel(a, b).update({ remove_members: [String(a), String(b)] });
};
