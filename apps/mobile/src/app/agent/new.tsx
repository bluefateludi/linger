// New Agent: a general Agent on one of the Human's Computers, made as the
// Web's quick create makes it. It names itself from the first request, so
// the phone asks nothing and opens the new chat at once.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { newAgentTarget } from "../../agent/new-agent";
import {
  createTenantAgent,
  listLocalComputers,
  openDirectRoom,
} from "../../api/teamhub";
import { useTranslation } from "../../i18n/use-translation";
import { newAgentMessages as m } from "../../screens/new-agent.messages";
import { teamHubKey, useIdentity, useTeamHub } from "../../state/queries";
import { colors, space, type } from "../../theme";
import { Button, EmptyState } from "../../ui/controls";
import { SettingsGroup, SettingsRow } from "../../ui/settings";
import { Text } from "../../ui/text";

export default function NewAgentSheet() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const teamHub = useTeamHub();
  const client = useQueryClient();
  const tenantId = useIdentity().data?.tenantId;
  const computers = useQuery({
    queryKey: teamHubKey(teamHub.hostId, "local-computers", tenantId),
    enabled: teamHub.connected && !!tenantId,
    queryFn: () =>
      teamHub.run((session) => listLocalComputers(session, tenantId ?? "")),
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // A repeated create makes another Agent, so a retry after the chat failed
  // to open reuses the Agent already made.
  const created = useRef<string | undefined>(undefined);

  const target = computers.data
    ? newAgentTarget(computers.data.items)
    : undefined;

  const create = async () => {
    if (!tenantId || !target || typeof target === "string") return;
    setBusy(true);
    setFailed(false);
    try {
      const agentId =
        created.current ??
        (
          await teamHub.run((session) =>
            createTenantAgent(session, tenantId, target.request),
          )
        ).actor.id;
      created.current = agentId;
      const room = await teamHub.run((session) =>
        openDirectRoom(session, tenantId, agentId),
      );
      await client.invalidateQueries({
        queryKey: teamHubKey(teamHub.hostId, "rooms"),
      });
      router.dismiss();
      router.push(`/rooms/${room.id}`);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      style={[
        styles.screen,
        Platform.OS === "android" && { paddingTop: insets.top },
      ]}
    >
      <View style={styles.bar}>
        <Button
          label={t(m.cancel)}
          variant="quiet"
          compact
          onPress={() => router.back()}
        />
      </View>
      <Text style={styles.title} accessibilityRole="header">
        {t(m.title)}
      </Text>
      {computers.isPending ? (
        <EmptyState title={t(m.loading)} busy />
      ) : !target || target === "no_computer" ? (
        <EmptyState title={t(m.noComputer)} body={t(m.noComputerBody)} />
      ) : target === "no_model" ? (
        <EmptyState title={t(m.noModel)} body={t(m.noModelBody)} />
      ) : (
        <View style={styles.body}>
          <Text style={[type.body, styles.lead]}>{t(m.explain)}</Text>
          <SettingsGroup>
            <SettingsRow title={t(m.computer)} detail={target.computerName} />
            <SettingsRow title={t(m.model)} detail={target.modelLabel} />
          </SettingsGroup>
          {failed ? (
            <Text style={styles.error} accessibilityRole="alert">
              {t(m.failed)}
            </Text>
          ) : null}
          <Button
            label={failed ? t(m.retry) : t(m.create)}
            busy={busy}
            onPress={() => void create()}
            style={styles.create}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.sidebar },
  bar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: space.sm,
    paddingTop: space.sm,
  },
  title: {
    ...StyleSheet.flatten(type.heading),
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
  },
  body: { gap: space.lg, paddingTop: space.lg },
  lead: { paddingHorizontal: space.lg, color: colors.secondary },
  error: {
    ...StyleSheet.flatten(type.small),
    color: colors.danger,
    paddingHorizontal: space.lg,
  },
  create: { marginHorizontal: space.lg },
});
