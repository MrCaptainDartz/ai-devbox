import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  deleteSecretRpc,
  parseSecretHosts,
  upsertSecretRpc,
  validateSecretEnv,
  validateSecretHosts,
  validateSecretName,
  type SecretMetadata,
} from "../shared/secrets";
import {
  cardStyle,
  errMsg,
  PillButton,
  rowCardStyle,
  secretsQueryKey,
  TabStateCard,
  TagPill,
  textInputStyle,
  useDevboxSecrets,
} from "./ui";

type TabProps = Pick<PluginScreenProps, "theme" | "host" | "layout">;

const EMPTY_ADD_FORM = { name: "", env: "", hosts: "", port: "443", desc: "", value: "" };

const formatHosts = (hosts: readonly string[], port: number) =>
  hosts.map((h) => (port !== 443 ? `${h}:${port}` : h)).join(", ");

export function DevboxSecretsTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const upsertSecret = useRpc(upsertSecretRpc);
  const deleteSecret = useRpc(deleteSecretRpc);
  const query = useDevboxSecrets(host.id);
  const secrets = query.data?.secrets ?? [];

  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_ADD_FORM);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [rotateTarget, setRotateTarget] = useState<SecretMetadata | null>(null);
  const [rotateValue, setRotateValue] = useState("");
  const [rotateErr, setRotateErr] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SecretMetadata | null>(null);

  const setField = (key: keyof typeof EMPTY_ADD_FORM, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (formErr) setFormErr(null);
  };

  const openAddModal = () => {
    setForm(EMPTY_ADD_FORM);
    setFormErr(null);
    setAddOpen(true);
  };

  const closeAddModal = () => {
    setAddOpen(false);
    setForm((prev) => ({ ...prev, value: "" }));
    setFormErr(null);
  };

  const closeRotateModal = () => {
    setRotateTarget(null);
    setRotateValue("");
    setRotateErr(null);
  };

  const invalidateSecrets = () => {
    void queryClient.invalidateQueries({ queryKey: secretsQueryKey(host.id) });
    void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
  };

  const addMut = useMutation({
    mutationFn: () => upsertSecret({
      name: form.name.trim().toLowerCase(),
      env: form.env.trim().toUpperCase(),
      hosts: parseSecretHosts(form.hosts),
      port: Number(form.port.trim() || "443"),
      description: form.desc.trim(),
      value: form.value,
    }),
    onSuccess: ({ secret }) => {
      closeAddModal();
      toast.show(`Added secret ${secret.name}`, { variant: "success" });
      invalidateSecrets();
    },
    onError: (err) => setFormErr(errMsg(err)),
  });

  const rotateMut = useMutation({
    mutationFn: (sec: SecretMetadata) => upsertSecret({
      name: sec.name,
      env: sec.env,
      hosts: sec.hosts,
      port: sec.port,
      description: sec.description,
      value: rotateValue,
    }),
    onSuccess: ({ secret }) => {
      closeRotateModal();
      toast.show(
        secret.usedByCount > 0
          ? `Rotated ${secret.name} (Sleep/Wake running VMs; sleeping VMs pick it up on Wake)`
          : `Rotated ${secret.name}`,
        { variant: "success" },
      );
      invalidateSecrets();
    },
    onError: (err) => setRotateErr(errMsg(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (name: string) => deleteSecret({ name }),
    onSuccess: ({ deleted, affectedInstances }) => {
      setDeleteTarget(null);
      toast.show(
        affectedInstances.length > 0
          ? `Deleted ${deleted} (rebuild ${affectedInstances.length} workspace(s) to drop it)`
          : `Deleted secret ${deleted}`,
        { variant: "info" },
      );
      invalidateSecrets();
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const submitAddForm = () => {
    if (addMut.isPending) return;
    const name = form.name.trim().toLowerCase();
    const nameErr = validateSecretName(name);
    if (nameErr) { setFormErr(nameErr); return; }
    if (secrets.some((s) => s.name === name)) {
      setFormErr(`Secret '${name}' already exists. Rotate or delete it instead.`);
      return;
    }
    const envErr = validateSecretEnv(form.env);
    if (envErr) { setFormErr(envErr); return; }
    const hosts = parseSecretHosts(form.hosts);
    const hostErr = validateSecretHosts(hosts);
    if (hostErr) { setFormErr(hostErr); return; }
    const port = Number(form.port.trim() || "443");
    if (!Number.isInteger(port) || port < 1 || port > 65535) { setFormErr("Port must be between 1 and 65535."); return; }
    if (!form.value) { setFormErr("Secret value is required."); return; }
    if (/[\0\r\n]/.test(form.value)) { setFormErr("Secret value must be a single line."); return; }
    setFormErr(null);
    addMut.mutate();
  };

  const submitRotate = () => {
    if (rotateMut.isPending || !rotateTarget) return;
    if (!rotateValue) { setRotateErr("New secret value is required."); return; }
    if (/[\0\r\n]/.test(rotateValue)) { setRotateErr("Secret value must be a single line."); return; }
    setRotateErr(null);
    rotateMut.mutate(rotateTarget);
  };

  const pad = layout.compact ? 14 : 24;
  const busy = addMut.isPending || rotateMut.isPending || deleteMut.isPending;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 16 }}>
        <View style={{ flexDirection: layout.compact ? "column" : "row", justifyContent: "space-between", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>Custom API secrets</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              Host-proxied HTTPS tokens, opt-in per workspace under Network.
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
            <PillButton c={c} icon="Plus" label="Add secret" variant="surface" disabled={busy} onPress={openAddModal} />
          </View>
        </View>

        {query.isLoading ? (
          <TabStateCard c={c} message="Loading secrets…" />
        ) : query.isError ? (
          <TabStateCard
            c={c}
            tone="danger"
            message={`Could not load custom API secrets: ${errMsg(query.error)}`}
            action={<PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void query.refetch()} />}
          />
        ) : secrets.length === 0 ? (
          <TabStateCard
            c={c}
            icon="KeyRound"
            title="No custom API secrets configured"
            message="Write-only under devbox, never exposed inside microVMs."
            action={<PillButton c={c} icon="Plus" label="Add secret" variant="surface" disabled={busy} onPress={openAddModal} />}
          />
        ) : (
          <View style={{ gap: 10 }}>
            {secrets.map((sec) => (
              <View key={sec.name} style={rowCardStyle(c, layout.compact)}>
                <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                  <View style={{ paddingTop: 2 }}>
                    <Icon name="KeyRound" size={16} color={c.foregroundMuted} />
                  </View>
                  <View style={{ flex: 1, gap: 3 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{sec.name}</Text>
                      <TagPill c={c} label={sec.env} color={c.statusSuccess} />
                    </View>
                    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13 }}>
                      {formatHosts(sec.hosts, sec.port)}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      {sec.description ? (
                        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
                          {sec.description}
                        </Text>
                      ) : null}
                      <Text style={{ color: c.foregroundMuted, fontSize: 11, opacity: 0.75, flexShrink: 0 }}>
                        {sec.usedByCount > 0 ? `${sec.usedByCount} workspace${sec.usedByCount === 1 ? "" : "s"}` : "Unused"}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
                  <PillButton c={c} icon="RefreshCw" label="Rotate" variant="surface" size="xs" disabled={busy} onPress={() => { setRotateTarget(sec); setRotateValue(""); setRotateErr(null); }} />
                  <PillButton c={c} icon="Trash2" variant="outline" accessibilityLabel={`Delete ${sec.name}`} disabled={busy} onPress={() => setDeleteTarget(sec)} />
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <Modal
        title="Add API secret"
        open={addOpen}
        onOpenChange={(next) => { if (!addMut.isPending) { if (next) setAddOpen(true); else closeAddModal(); } }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Name (slug)</Text>
              <TextInput
                value={form.name}
                onChangeText={(t) => setField("name", t)}
                placeholder="proxmox-ro"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
              <View style={{ flex: 2, gap: 4 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Env variable</Text>
                <TextInput
                  value={form.env}
                  onChangeText={(t) => setField("env", t.toUpperCase())}
                  placeholder="PROXMOX_API_TOKEN"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!addMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>HTTPS port</Text>
                <TextInput
                  value={form.port}
                  onChangeText={(t) => setField("port", t)}
                  placeholder="443"
                  placeholderTextColor={c.foregroundMuted}
                  keyboardType="numeric"
                  editable={!addMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Allowed hosts (domain or IPv4)</Text>
              <TextInput
                value={form.hosts}
                onChangeText={(t) => setField("hosts", t)}
                placeholder="pve.infra.local, api.stripe.com"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Secret value</Text>
              <TextInput
                value={form.value}
                onChangeText={(t) => setField("value", t)}
                placeholder="Paste API token or key"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Description (optional, visible to Bots & Full Access)</Text>
              <TextInput
                value={form.desc}
                onChangeText={(t) => setField("desc", t)}
                placeholder="Proxmox VE API (read-only)"
                placeholderTextColor={c.foregroundMuted}
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              Write-only under devbox, injected in HTTPS headers outside microVMs.
            </Text>

            {formErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{formErr}</Text>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={addMut.isPending} onPress={closeAddModal} />
              <PillButton c={c} label={addMut.isPending ? "Saving…" : "Add secret"} variant="primary" size="md" flex disabled={addMut.isPending} onPress={submitAddForm} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={rotateTarget ? `Rotate ${rotateTarget.name}` : "Rotate secret"}
        open={rotateTarget !== null}
        onOpenChange={(next) => { if (!rotateMut.isPending && !next) closeRotateModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {rotateTarget ? (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <TagPill c={c} label={rotateTarget.env} color={c.statusSuccess} />
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
                  {formatHosts(rotateTarget.hosts, rotateTarget.port)}
                </Text>
              </View>
            ) : null}
            <View style={{ gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>New secret value</Text>
              <TextInput
                value={rotateValue}
                onChangeText={(t) => { setRotateValue(t); if (rotateErr) setRotateErr(null); }}
                placeholder="Paste new API token or key"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!rotateMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              Sleep & Wake running workspaces to apply.
            </Text>
            {rotateErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{rotateErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={rotateMut.isPending} onPress={closeRotateModal} />
              <PillButton c={c} label={rotateMut.isPending ? "Rotating…" : "Rotate value"} variant="primary" size="md" flex disabled={rotateMut.isPending} onPress={submitRotate} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal title="Delete secret" open={deleteTarget !== null} onOpenChange={(next) => { if (!deleteMut.isPending && !next) setDeleteTarget(null); }}>
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foreground, fontSize: 14 }}>
              Delete secret <Text style={{ fontWeight: "600" }}>{deleteTarget?.name}</Text> ({deleteTarget?.env})?
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
              {deleteTarget && deleteTarget.usedByCount > 0
                ? `Used by ${deleteTarget.usedByCount} workspace${deleteTarget.usedByCount === 1 ? "" : "s"}.\nStopped workspaces must be rebuilt before waking.`
                : "Permanently removed from devbox."}
            </Text>
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={deleteMut.isPending} onPress={() => setDeleteTarget(null)} />
              <PillButton c={c} label={deleteMut.isPending ? "Deleting…" : "Delete secret"} variant="danger" size="md" flex disabled={deleteMut.isPending || !deleteTarget} onPress={() => deleteTarget && deleteMut.mutate(deleteTarget.name)} />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
