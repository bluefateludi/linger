// Full-screen voice: Live with Another Me, or a meeting recording.

import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";

import { useTranslation } from "../../i18n/use-translation";
import { isVoiceMode, takeLiveArm } from "../../voice";
import { useLiveCall } from "../../voice/live-context";
import { voiceLiveMessages } from "../../voice/live-screen.messages";
import { EmptyState } from "../../ui/controls";
import { LiveScreen } from "../../voice/live-screen";
import { RecordScreen } from "../../voice/record-screen";

export default function VoiceScreen() {
  const params = useLocalSearchParams<{ mode: string; roomId?: string }>();
  const [armed] = useState(takeLiveArm);
  const known = isVoiceMode(params.mode);
  useEffect(() => {
    if (!known) router.back();
  }, [known]);
  const { t } = useTranslation();
  // One voice feature holds the microphone at a time: a Live call folded
  // into the pill must end before a recording starts.
  const liveRunning = !!useLiveCall();
  if (!known) return null;
  if (params.mode === "record") {
    if (liveRunning)
      return (
        <EmptyState
          title={t(voiceLiveMessages.endLiveFirst)}
          action={{
            label: t(voiceLiveMessages.close),
            onPress: () => router.back(),
          }}
        />
      );
    return <RecordScreen />;
  }
  return <LiveScreen roomId={params.roomId || undefined} autoStart={armed} />;
}
