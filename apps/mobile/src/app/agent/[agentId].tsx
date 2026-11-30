// An Agent's profile as a sheet, opened from its face: who it is, whether it
// is online, its instructions, the Routines that wake it in this chat and the
// connected accounts it may use. The phone turns Routines on and off and
// gives the Agent accounts (connecting a new one if needed); its details,
// instructions and Skills are edited on the computer.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  checkExternalConnection,
  createExternalConnection,
  getExternalConnection,
  listAgentAvailability,
  listConnectionAgentAccess,
  listExternalApps,
  setConnectionAgentAccess,
  updateRoutine,
  listExternalConnections,
  listRoomRoutines,
  listTenantAgents,
} from "../../api/teamhub";
import type {
  ExternalApp,
  ExternalConnection,
  Routine,
  TenantAgent,
} from "../../api/types";
import { canConnectNewAccount, connectLink } from "../../chat/connections";
import { openInBrowser } from "../../chat/decision-parts";
import { describeCadence } from "../../chat/routine-cadence";
import type { Message } from "../../i18n/messages";
import { useTranslation } from "../../i18n/use-translation";
import { agentMessages as m } from "../../screens/agent.messages";
import { teamHubKey, useIdentity, useTeamHub } from "../../state/queries";
import { colors, radius, space, type } from "../../theme";
import { AgentAvatar } from "../../ui/avatar";
import { Button, EmptyState } from "../../ui/controls";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  StatusLine,
} from "../../ui/settings";
import { Text } from "../../ui/text";

type Tab = "details" | "routines" | "connectors";

const TABS: { id: Tab; label: Message<string> }[] = [
  { id: "details", label: m.details },
  { id: "routines", label: m.routines },
  { id: "connectors", label: m.connectors },
];

function useAgent(agentId: string) {
  const teamHub = useTeamHub();
  const tenantId = useIdentity().data?.tenantId;
  return useQuery({
    queryKey: teamHubKey(teamHub.hostId, "agent", tenantId, agentId),
    enabled: teamHub.connected && !!tenantId,
    queryFn: async (): Promise<TenantAgent | null> => {
      let cursor: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        const result = await teamHub.run((session) =>
          listTenantAgents(session, tenantId ?? "", cursor),
        );
        const found = result.items.find((item) => item.actor.id === agentId);
        if (found) return found;
        if (!result.page.has_more || !result.page.next_cursor) break;
        cursor = result.page.next_cursor;
      }
      return null;
    },
  });
}

function useAvailability(agentId: string) {
  const teamHub = useTeamHub();
  const tenantId = useIdentity().data?.tenantId;
  const query = useQuery({
    queryKey: teamHubKey(teamHub.hostId, "agent-availability", tenantId),
    enabled: teamHub.connected && !!tenantId,
    queryFn: () =>
      teamHub.run((session) => listAgentAvailability(session, tenantId ?? "")),
  });
  return query.data?.items.find((item) => item.actor_id === agentId);
}

function Segmented(props: {
  readonly value: Tab;
  readonly onChange: (tab: Tab) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.segmented} accessibilityRole="tablist">
      {TABS.map((tab) => {
        const selected = tab.id === props.value;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => props.onChange(tab.id)}
            style={[styles.segment, selected && styles.segmentOn]}
          >
            <Text
              style={[styles.segmentText, selected && styles.segmentTextOn]}
            >
              {t(tab.label)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Details(props: { readonly agent: TenantAgent }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const instructions = props.agent.instructions.trim();
  return (
    <>
      {props.agent.description ? (
        <SettingsGroup label={t(m.about)}>
          <View style={styles.textBlock}>
            <Text style={type.chat}>{props.agent.description}</Text>
          </View>
        </SettingsGroup>
      ) : null}
      {instructions ? (
        <SettingsGroup label={t(m.instructions)}>
          <View style={styles.textBlock}>
            <Text style={type.chat} numberOfLines={open ? undefined : 6}>
              {instructions}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setOpen(!open)}
              hitSlop={8}
            >
              <Text style={styles.more}>
                {open ? t(m.showLess) : t(m.showMore)}
              </Text>
            </Pressable>
          </View>
        </SettingsGroup>
      ) : null}
      <SettingsGroup>
        <SettingsRow title={t(m.model)} detail={props.agent.runtime.model} />
      </SettingsGroup>
    </>
  );
}

function Routines(props: {
  readonly agentId: string;
  readonly roomId?: string;
}) {
  const { t } = useTranslation();
  const teamHub = useTeamHub();
  const client = useQueryClient();
  const roomId = props.roomId;
  const key = teamHubKey(teamHub.hostId, "routines", roomId);
  const routines = useQuery({
    queryKey: key,
    enabled: teamHub.connected && !!roomId,
    queryFn: () =>
      teamHub.run((session) => listRoomRoutines(session, roomId ?? "")),
  });
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  if (!roomId) return <EmptyState title={t(m.openFromChat)} />;
  if (routines.isPending) return <EmptyState title={t(m.loading)} busy />;
  // Routines without a named Agent wake whoever the chat belongs to.
  const items = (routines.data?.items ?? []).filter(
    (routine) =>
      !routine.mention_actor_id || routine.mention_actor_id === props.agentId,
  );
  if (items.length === 0) return <EmptyState title={t(m.noRoutines)} />;

  // Turning a Routine on or off is the one change the phone makes; the
  // revision guards against an edit made on the computer meanwhile.
  const toggle = async (routine: Routine, enabled: boolean) => {
    setFailed(false);
    setSaving((current) => new Set(current).add(routine.id));
    try {
      const updated = await teamHub.run((session) =>
        updateRoutine(session, routine.id, {
          expected_revision: routine.revision,
          enabled,
        }),
      );
      client.setQueryData<typeof routines.data>(key, (current) =>
        current
          ? {
              ...current,
              items: current.items.map((item) =>
                item.id === updated.id ? updated : item,
              ),
            }
          : current,
      );
    } catch {
      setFailed(true);
      await client.invalidateQueries({ queryKey: key });
    } finally {
      setSaving((current) => {
        const next = new Set(current);
        next.delete(routine.id);
        return next;
      });
    }
  };

  return (
    <>
      <SettingsGroup>
        {items.map((routine) => (
          <SettingsRow
            key={routine.id}
            title={routine.name}
            subtitle={describeCadence(routine.cadence, t)}
            trailing={
              <SettingsSwitch
                value={routine.enabled}
                disabled={saving.has(routine.id)}
                onValueChange={(value) => void toggle(routine, value)}
                accessibilityLabel={routine.name}
              />
            }
          />
        ))}
      </SettingsGroup>
      {failed ? (
        <Text style={styles.problem} accessibilityRole="alert">
          {t(m.saveFailed)}
        </Text>
      ) : null}
    </>
  );
}

interface ConnectorRow {
  readonly connection: ExternalConnection;
  readonly app: string;
  readonly granted: boolean;
}

/**
 * The Agent's accounts: every active Connection this Agent may be given,
 * with a switch for its access, and Connect an App to sign in to a new one,
 * which the Agent then gets.
 */
function Connectors(props: { readonly agentId: string }) {
  const { t } = useTranslation();
  const teamHub = useTeamHub();
  const client = useQueryClient();
  const key = teamHubKey(teamHub.hostId, "agent-connectors", props.agentId);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<string | undefined>();
  const [failed, setFailed] = useState(false);
  const data = useQuery({
    queryKey: key,
    enabled: teamHub.connected,
    queryFn: () =>
      teamHub.run(async (session) => {
        const [apps, connections] = await Promise.all([
          listExternalApps(session),
          listExternalConnections(session),
        ]);
        const names = new Map(
          apps.apps.map((app) => [app.key, app.display_name]),
        );
        const active = connections.connections.filter(
          (connection) => connection.status === "active",
        );
        const access = await Promise.all(
          active.map((connection) =>
            listConnectionAgentAccess(session, connection.id).then(
              (list) => ({ connection, list }),
              () => ({ connection, list: { agents: [] } }),
            ),
          ),
        );
        const rows: ConnectorRow[] = [];
        for (const { connection, list } of access) {
          const entry = list.agents.find(
            (agent) => agent.agent_actor_id === props.agentId,
          );
          if (!entry) continue;
          rows.push({
            connection,
            app: names.get(connection.provider) ?? connection.provider,
            granted: entry.granted,
          });
        }
        return {
          rows,
          apps: apps.apps.filter(canConnectNewAccount),
          connections: connections.connections,
        };
      }),
  });

  const setAccess = async (connectionId: string, granted: boolean) => {
    setFailed(false);
    setBusy(connectionId);
    try {
      await teamHub.run((session) =>
        setConnectionAgentAccess(session, connectionId, props.agentId, granted),
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(undefined);
      await client.invalidateQueries({ queryKey: key });
    }
  };

  const connect = async (app: ExternalApp) => {
    setFailed(false);
    setBusy(app.key);
    try {
      const { connection, connectUrl } = await connectLink(
        app.key,
        data.data?.connections ?? [],
        {
          get: (id) =>
            teamHub.run((session) => getExternalConnection(session, id)),
          create: (appKey) =>
            teamHub.run((session) => createExternalConnection(session, appKey)),
        },
      );
      if (connectUrl) await openInBrowser(connectUrl);
      const current = await teamHub.run((session) =>
        getExternalConnection(session, connection.id),
      );
      if (current.status !== "active")
        await teamHub.run((session) =>
          checkExternalConnection(session, current),
        );
      // Only the owner's Another Me gets a new account by itself; the Agent
      // the Human connected it from gets it too.
      await teamHub
        .run((session) =>
          setConnectionAgentAccess(session, connection.id, props.agentId, true),
        )
        .catch(() => undefined);
      setPicking(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(undefined);
      await client.invalidateQueries({ queryKey: key });
      await client.invalidateQueries({
        queryKey: teamHubKey(teamHub.hostId, "external-connections"),
      });
    }
  };

  if (data.isPending) return <EmptyState title={t(m.loading)} busy />;
  const rows = data.data?.rows ?? [];
  const apps = data.data?.apps ?? [];
  return (
    <>
      {rows.length === 0 ? (
        <EmptyState title={t(m.noAccounts)} />
      ) : (
        <SettingsGroup>
          {rows.map((row) => (
            <SettingsRow
              key={row.connection.id}
              title={row.app}
              subtitle={row.connection.identity_label}
              trailing={
                <SettingsSwitch
                  value={row.granted}
                  disabled={busy === row.connection.id}
                  onValueChange={(value) =>
                    void setAccess(row.connection.id, value)
                  }
                  accessibilityLabel={row.app}
                />
              }
            />
          ))}
        </SettingsGroup>
      )}
      {apps.length > 0 ? (
        <SettingsGroup label={picking ? t(m.chooseApp) : undefined}>
          {picking ? (
            apps.map((app) => (
              <SettingsRow
                key={app.key}
                title={app.display_name}
                detail={busy === app.key ? t(m.connecting) : undefined}
                chevron
                onPress={busy ? undefined : () => void connect(app)}
              />
            ))
          ) : (
            <SettingsRow
              title={t(m.connectApp)}
              tone="accent"
              onPress={() => setPicking(true)}
            />
          )}
        </SettingsGroup>
      ) : null}
      {failed ? (
        <Text style={styles.problem} accessibilityRole="alert">
          {t(m.saveFailed)}
        </Text>
      ) : null}
    </>
  );
}

export default function AgentSheet() {
  const { t } = useTranslation();
  const {
    agentId,
    roomId,
    tab: openTab,
  } = useLocalSearchParams<{
    agentId: string;
    roomId?: string;
    tab?: string;
  }>();
  const agent = useAgent(agentId);
  const availability = useAvailability(agentId);
  const [tab, setTab] = useState<Tab>(
    TABS.some((item) => item.id === openTab) ? (openTab as Tab) : "details",
  );
  // TeamHub can call an Agent available while the computer that runs it is
  // offline; the sheet follows the same rule as the chat's status strip.
  const runtime = availability?.local_runtime_status;
  const computerDown =
    runtime?.computer_status === "offline" ||
    runtime?.connection_status === "offline" ||
    runtime?.connection_status === "reconnecting";
  const online =
    !computerDown &&
    availability &&
    availability.availability.status !== "offline" &&
    availability.availability.status !== "error";
  // A modal is a page sheet below the status bar on iOS, but fills the
  // screen on Android.
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[
        styles.screen,
        Platform.OS === "android" && { paddingTop: insets.top },
      ]}
    >
      <View style={styles.bar}>
        <Button
          label={t(m.close)}
          variant="quiet"
          compact
          onPress={() => router.back()}
        />
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.head}>
          <AgentAvatar actorId={agentId} size={72} />
          <Text style={styles.name} accessibilityRole="header">
            {agent.data?.actor.display_name ?? ""}
          </Text>
          {availability ? (
            <StatusLine
              tone={online ? "success" : "muted"}
              text={
                computerDown
                  ? t(m.cannotRunTasks)
                  : availability.availability.label
              }
            />
          ) : null}
        </View>
        <View style={styles.tabs}>
          <Segmented value={tab} onChange={setTab} />
        </View>
        {agent.isPending ? (
          <EmptyState title={t(m.loading)} busy />
        ) : !agent.data ? (
          <EmptyState title={t(m.unavailable)} />
        ) : tab === "details" ? (
          <Details agent={agent.data} />
        ) : tab === "routines" ? (
          <Routines agentId={agentId} roomId={roomId || undefined} />
        ) : (
          <Connectors agentId={agentId} />
        )}
      </ScrollView>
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
  content: { paddingBottom: space.xxl * 2 },
  head: { alignItems: "center", gap: space.xs, paddingTop: space.sm },
  name: { ...StyleSheet.flatten(type.headline), marginTop: space.sm },
  tabs: { paddingHorizontal: space.lg, paddingTop: space.lg },
  problem: {
    ...StyleSheet.flatten(type.small),
    color: colors.danger,
    paddingHorizontal: space.xl,
    paddingTop: space.md,
  },
  segmented: {
    flexDirection: "row",
    padding: 2,
    borderRadius: radius.lg,
    backgroundColor: colors.sidebarMuted,
  },
  segment: {
    flex: 1,
    minHeight: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
  },
  segmentOn: { backgroundColor: colors.surface },
  segmentText: { ...StyleSheet.flatten(type.ui), color: colors.muted },
  segmentTextOn: { color: colors.ink, fontWeight: "500" },
  textBlock: { padding: space.lg, gap: space.sm },
  more: { ...StyleSheet.flatten(type.small), color: colors.accent },
});
