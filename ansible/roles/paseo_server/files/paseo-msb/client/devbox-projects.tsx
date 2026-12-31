import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { deleteProjectRpc, importProjectRpc, listProjectsRpc, syncProjectsRpc } from "../shared/projects";
import { cardStyle, errMsg, forgeLabel, PillButton, rowCardStyle, TabStateCard, TagPill, textInputStyle } from "./ui";

type TabProps = Pick<PluginScreenProps, "theme" | "host" | "layout">;

export function DevboxProjectsTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listProjects = useRpc(listProjectsRpc);
  const importProject = useRpc(importProjectRpc);
  const syncProjects = useRpc(syncProjectsRpc);
  const deleteProject = useRpc(deleteProjectRpc);

  const [filter, setFilter] = useState("all");
  const [importOpen, setImportOpen] = useState(false);
  const [sourceOverride, setSourceOverride] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const queryKey = ["devbox-projects", host.id];
  const query = useQuery({ queryKey, queryFn: () => listProjects({}), staleTime: 15_000 });

  const forges = query.data?.forges ?? [];
  const projects = query.data?.projects ?? [];
  const sources = useMemo(() => [...forges, "public"], [forges]);
  const source = sourceOverride && sources.includes(sourceOverride) ? sourceOverride : (forges[0] ?? "public");

  const filterTabs = useMemo(
    () => ["all", ...Array.from(new Set([...forges, ...projects.map((p) => p.forge)]))],
    [forges, projects],
  );
  const activeFilter = filterTabs.includes(filter) ? filter : "all";
  const visibleProjects = useMemo(
    () => (activeFilter === "all" ? projects : projects.filter((p) => p.forge === activeFilter)),
    [activeFilter, projects],
  );

  const openImportModal = () => {
    setImportError(null);
    setImportOpen(true);
  };

  const importMut = useMutation({
    mutationFn: () => (source === "public" ? importProject({ url: target.trim() }) : importProject({ forge: source, repo: target.trim() })),
    onSuccess: (res) => {
      setTarget("");
      setImportError(null);
      setImportOpen(false);
      toast.show(`Imported ${res.path.split("/").slice(-3).join("/")}`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ["devbox-forge-credentials", host.id] });
    },
    onError: (err) => setImportError(errMsg(err)),
  });

  const syncMut = useMutation({
    mutationFn: (project?: string) => syncProjects(project ? { project } : {}),
    onSuccess: ({ results }) => {
      const failed = results.filter((r) => !r.ok);
      if (failed.length > 0) toast.error(failed.map((r) => `${r.project}: ${r.error ?? "sync failed"}`).join(" · "));
      else if (results.length === 1) toast.show(`Synced ${results[0].project} (${results[0].sha ?? "ok"})`, { variant: "success" });
      else if (results.length > 1) toast.show(`Synced ${results.length} projects`, { variant: "success" });
      else toast.show("No projects to sync", { variant: "info" });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (project: string) => deleteProject({ project }),
    onSuccess: (res) => {
      setDeleteTarget(null);
      toast.show(`Deleted ${res.deleted}`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ["devbox-forge-credentials", host.id] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const handleCopyBotPath = async (id: string) => {
    try { await copyText(`/projects/${id}`); toast.show(`Copied /projects/${id}`, { variant: "info" }); }
    catch { toast.error("Could not copy path to clipboard"); }
  };

  const pad = layout.compact ? 14 : 24;
  const busy = importMut.isPending || syncMut.isPending || deleteMut.isPending;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 16 }}>
        <View style={{ flexDirection: layout.compact ? "column" : "row", justifyContent: "space-between", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignSelf: "flex-start", backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, padding: 3, gap: 2 }}>
            {filterTabs.map((tab) => {
              const active = activeFilter === tab;
              return (
                <Pressable
                  key={tab}
                  accessibilityRole="button"
                  onPress={() => setFilter(tab)}
                  style={{ backgroundColor: active ? c.surface2 : "transparent", paddingHorizontal: 14, paddingVertical: 5, borderRadius: 999 }}
                >
                  <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: active ? "600" : "500" }}>
                    {forgeLabel(tab)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
            <PillButton c={c} icon="RefreshCw" label={syncMut.isPending && syncMut.variables === undefined ? "Syncing…" : "Sync all"} variant="outline" disabled={busy || projects.length === 0} onPress={() => syncMut.mutate(undefined)} />
            <PillButton c={c} icon="Plus" label="Import project" variant="surface" disabled={busy} onPress={openImportModal} />
          </View>
        </View>

        {query.isLoading ? (
          <TabStateCard c={c} message="Loading projects…" />
        ) : query.isError ? (
          <TabStateCard
            c={c}
            tone="danger"
            message={`Could not load projects: ${errMsg(query.error)}`}
            action={<PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void query.refetch()} />}
          />
        ) : visibleProjects.length === 0 ? (
          <TabStateCard
            c={c}
            icon="FolderGit2"
            title={projects.length === 0 ? "No projects imported yet" : `No ${forgeLabel(activeFilter)} projects`}
            message="Imported repos are cloned via git-broker and mounted read-only at /projects for bots."
            action={projects.length === 0 ? <PillButton c={c} icon="Plus" label="Import project" variant="surface" onPress={openImportModal} /> : null}
          />
        ) : (
          <View style={{ gap: 10 }}>
            {visibleProjects.map((p) => {
              const isDeclaredForge = p.forge !== "public";
              return (
                <View key={p.id} style={rowCardStyle(c, layout.compact)}>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                    <View style={{ paddingTop: 2 }}>
                      <Icon name={isDeclaredForge ? "FolderGit2" : "Globe"} size={16} color={c.foregroundMuted} />
                    </View>
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{p.repo}</Text>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13 }}>/projects/{p.id}</Text>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>
                        {host.label} · {p.branch || "HEAD"} · {p.sha || "?"}
                      </Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
                    <TagPill c={c} label={forgeLabel(p.forge)} color={isDeclaredForge ? c.statusSuccess : c.foregroundMuted} size="sm" />
                    <PillButton c={c} icon="Copy" variant="outline" accessibilityLabel={`Copy /projects/${p.id}`} onPress={() => void handleCopyBotPath(p.id)} />
                    <PillButton c={c} icon="RefreshCw" label={syncMut.isPending && syncMut.variables === p.id ? "Syncing…" : "Sync"} variant="surface" size="xs" disabled={busy} onPress={() => syncMut.mutate(p.id)} />
                    <PillButton c={c} icon="Trash2" variant="outline" accessibilityLabel={`Delete ${p.id}`} disabled={busy} onPress={() => setDeleteTarget(p.id)} />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <Modal
        title="Import project"
        open={importOpen}
        onOpenChange={(next) => { if (!importMut.isPending) { setImportOpen(next); if (!next) setImportError(null); } }}
      >
        <Modal.Content>
          <View style={{ gap: 16 }}>
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>Source</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 3, gap: 4 }}>
                {sources.map((s) => {
                  const active = source === s;
                  return (
                    <Pressable
                      key={s}
                      accessibilityRole="button"
                      disabled={importMut.isPending}
                      onPress={() => { setSourceOverride(s); setImportError(null); }}
                      style={{ flex: 1, minWidth: 100, alignItems: "center", backgroundColor: active ? c.surface2 : "transparent", borderRadius: 7, paddingVertical: 7, paddingHorizontal: 10 }}
                    >
                      <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: active ? "600" : "500" }}>
                        {s === "public" ? "Public HTTPS" : forgeLabel(s)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>
                {source === "public" ? "Repository URL" : "Repository"}
              </Text>
              <TextInput
                value={target}
                onChangeText={(text) => { setTarget(text); if (importError) setImportError(null); }}
                placeholder={source === "public" ? "https://github.com/owner/repo.git" : "Owner/repo"}
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!importMut.isPending}
                onSubmitEditing={() => { if (target.trim() && !importMut.isPending) importMut.mutate(); }}
                style={textInputStyle(c, 14)}
              />
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {source === "public"
                  ? "Cloned over HTTPS (no forge keys) into /projects/public/<owner>/<name> and registered in Paseo."
                  : `Cloned via git-broker into /projects/${source}/<owner>/<name> (read-only for bots) and registered in Paseo.`}
              </Text>
            </View>

            {importError ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 13 }}>{importError}</Text>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={importMut.isPending} onPress={() => { setImportOpen(false); setImportError(null); }} />
              <PillButton c={c} label={importMut.isPending ? "Importing…" : "Import project"} variant="primary" size="md" flex disabled={importMut.isPending || !target.trim()} onPress={() => importMut.mutate()} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal title="Delete project" open={deleteTarget !== null} onOpenChange={(next) => { if (!deleteMut.isPending && !next) setDeleteTarget(null); }}>
        <Modal.Content>
          <View style={{ gap: 16 }}>
            <Text style={{ color: c.foreground, fontSize: 14 }}>
              Delete <Text style={{ fontWeight: "600" }}>{deleteTarget}</Text> from this Devbox?
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
              This removes the local /projects mirror on the VM and deletes the project and its workspaces from Paseo. The remote repository on your forge is untouched.
            </Text>
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={deleteMut.isPending} onPress={() => setDeleteTarget(null)} />
              <PillButton c={c} label={deleteMut.isPending ? "Deleting…" : "Delete project"} variant="danger" size="md" flex disabled={deleteMut.isPending || !deleteTarget} onPress={() => deleteTarget && deleteMut.mutate(deleteTarget)} />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
