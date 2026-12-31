import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  listForgeCredentialsRpc,
  updateForgeSshKeyRpc,
  updateForgeTokenRpc,
  type ForgeCredential,
} from "../shared/secrets";
import { cardStyle, errMsg, forgeLabel, PillButton, rowCardStyle, TabStateCard, TagPill, textInputStyle } from "./ui";

type TabProps = Pick<PluginScreenProps, "theme" | "host" | "layout">;

export function DevboxForgesTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listForges = useRpc(listForgeCredentialsRpc);
  const updateForgeToken = useRpc(updateForgeTokenRpc);
  const updateForgeSshKey = useRpc(updateForgeSshKeyRpc);

  const forgesQueryKey = ["devbox-forge-credentials", host.id] as const;
  const forgesQuery = useQuery({
    queryKey: forgesQueryKey,
    queryFn: () => listForges({}),
    staleTime: 15_000,
  });
  const forges = forgesQuery.data?.forges ?? [];

  const [forgeTokenTarget, setForgeTokenTarget] = useState<ForgeCredential | null>(null);
  const [forgeTokenInput, setForgeTokenInput] = useState("");
  const [forgeTokenErr, setForgeTokenErr] = useState<string | null>(null);
  const [forgeKeyTarget, setForgeKeyTarget] = useState<ForgeCredential | null>(null);
  const [forgeKeyInput, setForgeKeyInput] = useState("");
  const [forgeKeyErr, setForgeKeyErr] = useState<string | null>(null);

  const closeTokenModal = () => { setForgeTokenTarget(null); setForgeTokenInput(""); setForgeTokenErr(null); };
  const closeKeyModal = () => { setForgeKeyTarget(null); setForgeKeyInput(""); setForgeKeyErr(null); };

  const forgeTokenMut = useMutation({
    mutationFn: (forge: ForgeCredential) => updateForgeToken({ forge: forge.name, token: forgeTokenInput }),
    onSuccess: ({ name }, forge) => {
      closeTokenModal();
      toast.show(
        forge.hasToken
          ? `Updated ${name} API token (Sleep/Wake running VMs; sleeping VMs pick it up on Wake)`
          : `Saved ${name} API token (Rebuild existing ${name} workspaces to attach $FORGE_TOKEN)`,
        { variant: "success" },
      );
      void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    },
    onError: (err) => setForgeTokenErr(errMsg(err)),
  });

  const forgeKeyMut = useMutation({
    mutationFn: (forge: ForgeCredential) => updateForgeSshKey({ forge: forge.name, privateKey: forgeKeyInput }),
    onSuccess: ({ name }) => {
      closeKeyModal();
      toast.show(`Updated ${name} SSH key (takes effect on next Git fetch/push)`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    },
    onError: (err) => setForgeKeyErr(errMsg(err)),
  });

  const submitForgeToken = () => {
    if (forgeTokenMut.isPending || !forgeTokenTarget) return;
    if (!forgeTokenInput) { setForgeTokenErr("Forge API token is required."); return; }
    if (/[\0\r\n]/.test(forgeTokenInput)) { setForgeTokenErr("Forge API token must be a single line."); return; }
    setForgeTokenErr(null);
    forgeTokenMut.mutate(forgeTokenTarget);
  };

  const submitForgeKey = () => {
    if (forgeKeyMut.isPending || !forgeKeyTarget) return;
    if (!forgeKeyInput.trim()) { setForgeKeyErr("SSH private key is required."); return; }
    setForgeKeyErr(null);
    forgeKeyMut.mutate(forgeKeyTarget);
  };

  const handleCopyPublicKey = async (forge: ForgeCredential) => {
    try {
      await copyText(forge.sshPublicKey);
      toast.show(`Copied ${forge.name} SSH public key`, { variant: "success" });
    } catch {
      toast.error("Could not copy SSH public key to clipboard");
    }
  };

  const pad = layout.compact ? 14 : 24;
  const busy = forgeTokenMut.isPending || forgeKeyMut.isPending;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 16 }}>
        <View style={{ gap: 2 }}>
          <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>Forges</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            Git SSH keys and $FORGE_TOKEN, auto-applied to matching forge workspaces.
          </Text>
        </View>

        {forgesQuery.isLoading ? (
          <TabStateCard c={c} message="Loading forges…" />
        ) : forgesQuery.isError ? (
          <TabStateCard
            c={c}
            tone="danger"
            message={`Could not load forges: ${errMsg(forgesQuery.error)}`}
            action={<PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void forgesQuery.refetch()} />}
          />
        ) : forges.length === 0 ? (
          <TabStateCard
            c={c}
            icon="GitBranch"
            title="No forges configured"
            message="Declare forges in Ansible to enable git-broker SSH access and $FORGE_TOKEN."
          />
        ) : (
          <View style={{ gap: 10 }}>
            {forges.map((forge) => {
              const hostsLabel = [
                forge.port !== 22 ? `${forge.host}:${forge.port}` : forge.host,
                ...forge.apiHosts,
              ].join(", ");
              return (
                <View key={forge.name} style={rowCardStyle(c, layout.compact)}>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                    <View style={{ paddingTop: 2 }}>
                      <Icon name="GitBranch" size={16} color={c.foregroundMuted} />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{forgeLabel(forge.name)}</Text>
                        <TagPill c={c} label={forge.hasSshKey ? "SSH" : "No SSH key"} color={forge.hasSshKey ? c.statusSuccess : (c.statusWarning ?? c.accent)} />
                        <TagPill c={c} label={forge.hasToken ? "API token" : "No API token"} color={forge.hasToken ? c.statusSuccess : c.foregroundMuted} />
                      </View>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13 }}>{hostsLabel}</Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
                    {forge.sshPublicKey ? (
                      <PillButton
                        c={c}
                        icon="Copy"
                        variant="outline"
                        size="xs"
                        accessibilityLabel={`Copy ${forge.name} SSH public key`}
                        disabled={busy}
                        onPress={() => void handleCopyPublicKey(forge)}
                      />
                    ) : null}
                    <PillButton
                      c={c}
                      icon="KeyRound"
                      label="SSH key"
                      variant="surface"
                      size="xs"
                      disabled={busy}
                      onPress={() => { setForgeKeyTarget(forge); setForgeKeyInput(""); setForgeKeyErr(null); }}
                    />
                    <PillButton
                      c={c}
                      icon="RefreshCw"
                      label="API token"
                      variant="surface"
                      size="xs"
                      disabled={busy}
                      onPress={() => { setForgeTokenTarget(forge); setForgeTokenInput(""); setForgeTokenErr(null); }}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <Modal
        title={forgeTokenTarget ? `Update ${forgeLabel(forgeTokenTarget.name)} API token` : "Update forge API token"}
        open={forgeTokenTarget !== null}
        onOpenChange={(next) => { if (!forgeTokenMut.isPending && !next) closeTokenModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {forgeTokenTarget ? (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <TagPill c={c} label="FORGE_TOKEN" color={c.statusSuccess} />
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
                  {[forgeTokenTarget.host, ...forgeTokenTarget.apiHosts].join(", ")}
                </Text>
              </View>
            ) : null}
            <View style={{ gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>API token</Text>
              <TextInput
                value={forgeTokenInput}
                onChangeText={(t) => { setForgeTokenInput(t); if (forgeTokenErr) setForgeTokenErr(null); }}
                placeholder="Paste forge API token"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!forgeTokenMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              {"Write-only under devbox.\nSleep & Wake running workspaces to apply (or Rebuild if none was set)."}
            </Text>
            {forgeTokenErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{forgeTokenErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={forgeTokenMut.isPending} onPress={closeTokenModal} />
              <PillButton c={c} label={forgeTokenMut.isPending ? "Saving…" : "Update token"} variant="primary" size="md" flex disabled={forgeTokenMut.isPending} onPress={submitForgeToken} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={forgeKeyTarget ? `Update ${forgeLabel(forgeKeyTarget.name)} SSH key` : "Update forge SSH key"}
        open={forgeKeyTarget !== null}
        onOpenChange={(next) => { if (!forgeKeyMut.isPending && !next) closeKeyModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {forgeKeyTarget ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {`${forgeKeyTarget.sshUser}@${forgeKeyTarget.host}${forgeKeyTarget.port !== 22 ? `:${forgeKeyTarget.port}` : ""}`}
              </Text>
            ) : null}
            <View style={{ gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>OpenSSH private key (unencrypted)</Text>
              <TextInput
                value={forgeKeyInput}
                onChangeText={(t) => { setForgeKeyInput(t); if (forgeKeyErr) setForgeKeyErr(null); }}
                placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----"}
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                multiline
                numberOfLines={6}
                textAlignVertical="top"
                editable={!forgeKeyMut.isPending}
                style={{ ...textInputStyle(c, 12), minHeight: 112 }}
              />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              {"Write-only under git-broker, active on next Git fetch/push.\nRegister the matching public key on the forge."}
            </Text>
            {forgeKeyErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{forgeKeyErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={forgeKeyMut.isPending} onPress={closeKeyModal} />
              <PillButton c={c} label={forgeKeyMut.isPending ? "Saving…" : "Update SSH key"} variant="primary" size="md" flex disabled={forgeKeyMut.isPending} onPress={submitForgeKey} />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
