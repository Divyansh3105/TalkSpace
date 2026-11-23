import useDocumentTitle from "../hooks/useDocumentTitle";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import useAuthUser from "../hooks/useAuthUser";
import { useQuery } from "@tanstack/react-query";
import { getStreamToken, openChatChannel } from "../lib/api";

import {
  Channel,
  Chat,
  MessageComposer,
  MessageList,
  Thread,
  ThreadHeader,
  WorkspaceNavigationProvider,
  defaultWorkspaceNavigation,
  useChannel,
  useChatContext,
  useStateStore,
} from "stream-chat-react";
import { ArrowLeftIcon, VideoIcon } from "lucide-react";
import { StreamChat, Thread as StreamThread } from "stream-chat";
import toast from "react-hot-toast";

import ChatLoader from "../components/ChatLoader";
import Avatar from "../components/Avatar";

const STREAM_API_KEY = import.meta.env.VITE_STREAM_API_KEY;

// Replaces Stream's ChannelHeader so the header follows the app theme and
// carries the call action inline instead of floating over it.
const membersSelector = (s) => ({ members: s.members });

const ChatHeader = ({ onVideoCall }) => {
  const channel = useChannel();
  const { client } = useChatContext();
  // Reactive, so presence changes repaint the header
  const { members } = useStateStore(channel.state, membersSelector);
  const other = Object.values(members).find(
    (m) => m.user?.id !== client.userID,
  )?.user;

  return (
    <div className="flex items-center gap-3 h-16 px-3 sm:px-5 border-b border-base-content/[0.06] bg-base-100">
      <Link
        to="/friends"
        className="btn btn-ghost btn-sm btn-circle lg:hidden"
        aria-label="Back to friends"
      >
        <ArrowLeftIcon className="size-5" />
      </Link>
      <Avatar src={other?.image} name={other?.name} className="size-10" isOnline={!!other?.online} />
      <div className="min-w-0 flex-1">
        <p className="font-semibold truncate">{other?.name}</p>
        <p className={`text-xs ${other?.online ? "text-success" : "text-base-content/50"}`}>
          {other?.online ? "Online" : "Offline"}
        </p>
      </div>
      <button
        onClick={onVideoCall}
        className="btn btn-sm bg-primary/10 text-primary border-transparent hover:bg-primary hover:text-primary-content hover:border-transparent gap-1.5"
        title="Start a video call"
      >
        <VideoIcon className="size-4" />
        <span className="hidden sm:inline">Video call</span>
      </button>
    </div>
  );
};

const ChatPage = () => {
  useDocumentTitle("Chat");
  const { id: targetUserId } = useParams();

  const [chatClient, setChatClient] = useState(null);
  const [channel, setChannel] = useState(null);
  const [loading, setLoading] = useState(true);

  const { authUser } = useAuthUser();

  const { data: tokenData } = useQuery({
    queryKey: ["streamToken", authUser?._id],
    queryFn: getStreamToken,
    enabled: !!authUser, // this will run only when authUser is available
  });

  useEffect(() => {
    let clientInstance = null;

    const initChat = async () => {
      if (!tokenData?.token || !authUser) return;

      try {


        clientInstance = StreamChat.getInstance(STREAM_API_KEY);

        await clientInstance.connectUser(
          {
            id: authUser._id,
            name: authUser.fullName,
            image: authUser.profilePic,
          },
          tokenData.token,
        );

        // Only the server creates the channel, and only between friends
        const { channelId } = await openChatChannel(targetUserId);
        // Render the instance watch() resolves with: it may supersede this one
        const currChannel = await clientInstance.channel("messaging", channelId).watch();

        setChatClient(clientInstance);
        setChannel(currChannel);
      } catch (error) {
        console.error("Error initializing chat:", error);
        // e.g. 403 "You can only chat with friends"
        toast.error(error.response?.data?.message ?? "Could not connect to chat. Please try again.");
      } finally {
        setLoading(false);
      }
    };

    initChat();

    return () => {
      if (clientInstance) clientInstance.disconnectUser().catch(console.error);
    };
  }, [tokenData, authUser, targetUserId]);

  const handleVideoCall = () => {
    if (channel) {
      const callUrl = `${window.location.origin}/call/${channel.id}`;

      channel.sendMessage({
        message: { text: `I've started a video call. Join me here: ${callUrl}` },
      });

      toast.success("Video call link sent successfully!");
    }
  };

  if (loading || !chatClient || !channel) return <ChatLoader />;

  return (
    <div className="w-full h-[calc(100dvh-8rem)] lg:h-[calc(100dvh-4rem)] flex">
      <Chat client={chatClient}>
        <ChatPanels channel={channel} client={chatClient} onVideoCall={handleVideoCall} />
      </Chat>
    </div>
  );
};

// v15 opens reply threads through "workspace navigation", which does nothing unless the app
// provides it. One channel is open here, plus at most one thread beside it.
const ChatPanels = ({ channel, client, onVideoCall }) => {
  const [thread, setThread] = useState(null);

  const navigation = useMemo(
    () => ({
      ...defaultWorkspaceNavigation,
      openChannels: [channel],
      isChannelActive: (cid) => cid === channel.cid,
      openThreads: thread ? [thread] : [],
      isThreadActive: (id) => !!id && id === thread?.id,
      isThreadDismissable: (id) => !!id && id === thread?.id,
      openThread: (target) =>
        setThread(
          target instanceof StreamThread
            ? target
            : client.threads.ensure({ channel: target.channel, parentMessage: target.message }),
        ),
      closeThread: () => setThread(null),
    }),
    [channel, client, thread],
  );

  return (
    <WorkspaceNavigationProvider value={navigation}>
      {/* On phones the thread replaces the channel; on desktop it sits beside it */}
      <div className={`${thread ? "hidden lg:flex" : "flex"} flex-1 min-w-0 flex-col`}>
        <Channel channel={channel}>
          <ChatHeader onVideoCall={onVideoCall} />
          <MessageList />
          <MessageComposer focus />
        </Channel>
      </div>
      {thread && (
        // Stream's styles are scoped to a .str-chat root, which only <Channel> renders itself
        <div className="str-chat flex flex-col w-full lg:w-96 lg:border-l border-base-content/[0.06]">
          <Thread thread={thread}>
            <ThreadHeader />
            <MessageList />
            <MessageComposer focus />
          </Thread>
        </div>
      )}
    </WorkspaceNavigationProvider>
  );
};
export default ChatPage;
