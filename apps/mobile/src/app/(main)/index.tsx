// Home: the direct chat with Another Me.
import { StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentStage } from "../../chat/agent-stage";
import { ChatHeader, ChatRoom } from "../../chat/chat-room";
import { ChatSkeleton, StageSkeleton } from "../../chat/chat-skeleton";
import { useTranslation } from "../../i18n/use-translation";
import { roomsMessages as m } from "../../screens/rooms.messages";
import { useAnotherMe, useDirectAgent, useTeamHub } from "../../state/queries";
import { colors } from "../../theme";
import { EmptyState } from "../../ui/controls";
import { StatusStrip } from "../../ui/status-strip";

export default function AnotherMeScreen() {
  const { t } = useTranslation();
  const teamHub = useTeamHub();
  const anotherMe = useAnotherMe();
  const roomId = anotherMe.data?.room_id;
  const agent = useDirectAgent(roomId);
  const name = agent?.display_name ?? "Linger";
  if (roomId)
    return (
      <ChatRoom
        roomId={roomId}
        header={
          agent ? (
            <AgentStage roomId={roomId} agent={agent} record />
          ) : (
            <ChatHeader title={name} />
          )
        }
        runsInHeader={!!agent}
        placeholder={t(m.messagePlaceholder, { name })}
        emptyTitle={t(m.anotherMeEmpty, { name })}
      />
    );
  const waiting = !teamHub.connected || anotherMe.isPending;
  return (
    <SafeAreaView style={styles.screen} edges={["top", "bottom"]}>
      {waiting ? <StageSkeleton /> : <ChatHeader title={name} />}
      <StatusStrip />
      {waiting ? (
        <ChatSkeleton
          caption={teamHub.connected ? undefined : t(m.waiting)}
          showComposer
        />
      ) : anotherMe.isError ? (
        <EmptyState
          title={t(m.couldNotLoad, { name })}
          action={{
            label: t(m.tryAgain),
            onPress: () => void anotherMe.refetch(),
          }}
        />
      ) : (
        <EmptyState
          title={t(m.gettingReady, { name })}
          body={t(m.gettingReadyBody)}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
});
