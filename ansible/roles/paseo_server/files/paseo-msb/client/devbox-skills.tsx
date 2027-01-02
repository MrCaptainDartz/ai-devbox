import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { listProjectsRpc, REPO_RE } from "../shared/projects";
import {
  deleteSkillRpc,
  getSkillRpc,
  importSkillRpc,
  listSkillsRpc,
  parseSkillAutoInvoke,
  saveSkillRpc,
  setSkillAutoInvoke,
  setSkillFrontmatterName,
  validateSkillName,
  type SkillDetail,
  type SkillSummary,
} from "../shared/skills";
import { cardStyle, CompactSwitch, errMsg, forgeLabel, PillButton, rowCardStyle, TabStateCard, TagPill, textInputStyle } from "./ui";

type TabProps = Pick<PluginScreenProps, "theme" | "host" | "layout">;

const NEW_SKILL_TEMPLATE = `---
name: my-skill
description: When an agent should use this skill.
---

# My skill

Describe the exact steps and rules here.
`;

function skillsQueryKey(hostId: string) {
  return ["devbox-skills", hostId] as const;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DevboxSkillsTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listSkills = useRpc(listSkillsRpc);
  const listProjects = useRpc(listProjectsRpc);
  const getSkill = useRpc(getSkillRpc);
  const saveSkill = useRpc(saveSkillRpc);
  const importSkill = useRpc(importSkillRpc);
  const deleteSkill = useRpc(deleteSkillRpc);

  const query = useQuery({
    queryKey: skillsQueryKey(host.id),
    queryFn: () => listSkills({}),
    staleTime: 15_000,
  });
  const projectsQuery = useQuery({
    queryKey: ["devbox-projects", host.id],
    queryFn: () => listProjects({}),
    staleTime: 15_000,
  });
  const skills = query.data?.skills ?? [];
  const forges = projectsQuery.data?.forges ?? [];

  const [editorMode, setEditorMode] = useState<"new" | "edit" | null>(null);
  const [editName, setEditName] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editExtraFiles, setEditExtraFiles] = useState<string[]>([]);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [loadingName, setLoadingName] = useState<string | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"github" | "forge">("github");
  const [importSource, setImportSource] = useState("");
  const [importForge, setImportForge] = useState<string | null>(null);
  const [importRepo, setImportRepo] = useState("");
  const [importPath, setImportPath] = useState("");
  const [importRef, setImportRef] = useState("");
  const [importName, setImportName] = useState("");
  const [allowAutoInvoke, setAllowAutoInvoke] = useState(true);
  const [importErr, setImportErr] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<SkillSummary | null>(null);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: skillsQueryKey(host.id) });
  };

  const openNewModal = () => {
    setEditorMode("new");
    setEditName("");
    setEditContent(NEW_SKILL_TEMPLATE);
    setEditExtraFiles([]);
    setEditErr(null);
  };

  const openEditModal = async (skill: SkillSummary) => {
    setLoadingName(skill.name);
    try {
      const detail: SkillDetail = await getSkill({ name: skill.name });
      setEditorMode("edit");
      setEditName(detail.name);
      setEditContent(detail.content);
      setEditExtraFiles(detail.extraFiles);
      setEditErr(null);
    } catch (err) {
      toast.error(`Failed to load ${skill.name}: ${errMsg(err)}`);
    } finally {
      setLoadingName(null);
    }
  };

  const closeEditor = () => {
    setEditorMode(null);
    setEditErr(null);
  };

  const selectedForge = importForge && forges.includes(importForge) ? importForge : (forges[0] ?? null);

  const openImportModal = () => {
    setImportMode("github");
    setImportSource("");
    setImportForge(forges[0] ?? null);
    setImportRepo("");
    setImportPath("");
    setImportRef("");
    setImportName("");
    setAllowAutoInvoke(true);
    setImportErr(null);
    setImportOpen(true);
  };

  const saveMut = useMutation({
    mutationFn: () =>
      saveSkill({
        name: editName.trim().toLowerCase(),
        content: editContent,
        preserveExtraFiles: editorMode === "edit",
        createOnly: editorMode === "new",
      }),
    onSuccess: ({ skill }) => {
      const wasNew = editorMode === "new";
      closeEditor();
      toast.show(wasNew ? `Added skill ${skill.name}` : `Saved skill ${skill.name}`, { variant: "success" });
      invalidate();
    },
    onError: (err) => setEditErr(errMsg(err)),
  });

  const importMut = useMutation({
    mutationFn: () => {
      const common = {
        ...(importName.trim() ? { name: importName.trim().toLowerCase() } : {}),
        allowAutoInvoke,
      };
      if (importMode === "forge" && selectedForge) {
        const cleanRepo = importRepo.trim().replace(/\.git$/i, "");
        return importSkill({
          forge: selectedForge,
          repo: cleanRepo,
          ...(importPath.trim() ? { path: importPath.trim() } : {}),
          ...(importRef.trim() ? { ref: importRef.trim() } : {}),
          ...common,
        });
      }
      return importSkill({
        source: importSource.trim(),
        ...common,
      });
    },
    onSuccess: ({ skills: added }) => {
      setImportOpen(false);
      setImportErr(null);
      const label = added.length === 1 ? `Imported skill ${added[0].name}` : `Imported ${added.length} skills`;
      toast.show(label, { variant: "success" });
      invalidate();
    },
    onError: (err) => {
      invalidate();
      setImportErr(errMsg(err));
    },
  });

  const deleteMut = useMutation({
    mutationFn: (name: string) => deleteSkill({ name }),
    onSuccess: ({ deleted }) => {
      setDeleteTarget(null);
      setDeleteErr(null);
      toast.show(`Deleted skill ${deleted}`, { variant: "success" });
      invalidate();
    },
    onError: (err) => setDeleteErr(errMsg(err)),
  });

  const submitSave = () => {
    const cleanName = editName.trim().toLowerCase();
    const nameErr = validateSkillName(cleanName);
    if (nameErr) {
      setEditErr(nameErr);
      return;
    }
    if (editorMode === "new" && skills.some((s) => s.name === cleanName)) {
      setEditErr(`Skill '${cleanName}' already exists. Edit it instead.`);
      return;
    }
    if (!editContent.trim()) {
      setEditErr("SKILL.md content cannot be empty.");
      return;
    }
    setEditErr(null);
    saveMut.mutate();
  };

  const submitImport = () => {
    if (importMode === "forge") {
      if (!selectedForge) {
        setImportErr("No configured forge available.");
        return;
      }
      const cleanRepo = importRepo.trim().replace(/\.git$/i, "");
      if (!REPO_RE.test(cleanRepo)) {
        setImportErr("Repository must be owner/name.");
        return;
      }
    } else if (!importSource.trim()) {
      setImportErr("Enter a GitHub repository path or URL.");
      return;
    }
    if (importName.trim()) {
      const nameErr = validateSkillName(importName.trim().toLowerCase());
      if (nameErr) {
        setImportErr(nameErr);
        return;
      }
    }
    setImportErr(null);
    importMut.mutate();
  };

  const pad = layout.compact ? 14 : 24;
  const busy = saveMut.isPending || importMut.isPending || deleteMut.isPending || loadingName !== null;
  const scrollPadStyle = { marginHorizontal: -6 };
  const scrollContentStyle = { gap: 12, paddingHorizontal: 6, paddingVertical: 6 };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{ padding: pad, gap: 16 }}
    >
      <View
        style={{
          flexDirection: layout.compact ? "column" : "row",
          alignItems: layout.compact ? "stretch" : "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "600" }}>Worker skills</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            Mounted read-only in Workers at /root/.agents/skills (Pi, Antigravity, Mistral Vibe).
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <PillButton
            c={c}
            icon="Download"
            label="Import"
            variant="surface"
            disabled={busy}
            onPress={openImportModal}
          />
          <PillButton
            c={c}
            icon="Plus"
            label="New skill"
            variant="primary"
            disabled={busy}
            onPress={openNewModal}
          />
        </View>
      </View>

      {query.isPending && !query.data ? (
        <TabStateCard c={c} message="Loading Worker skills…" />
      ) : query.isError && !query.data ? (
        <TabStateCard
          c={c}
          tone="danger"
          message={`Failed to load skills: ${errMsg(query.error)}`}
          action={<PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void query.refetch()} />}
        />
      ) : skills.length === 0 ? (
        <TabStateCard
          c={c}
          icon="BookOpen"
          title="No Worker skills yet"
          message="Import a skill from GitHub or a configured forge, or write one to share across Workers."
          action={
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <PillButton c={c} icon="Download" label="Import" variant="surface" onPress={openImportModal} />
              <PillButton c={c} icon="Plus" label="New skill" variant="primary" onPress={openNewModal} />
            </View>
          }
        />
      ) : (
        <View style={{ gap: 10 }}>
          {skills.map((skill) => {
            const isLoading = loadingName === skill.name;
            return (
              <View key={skill.name} style={rowCardStyle(c, layout.compact)}>
                <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <Icon name="BookOpen" size={14} color={c.foregroundMuted} />
                    <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{skill.name}</Text>
                    {!skill.autoInvoke ? <TagPill c={c} label="Manual only" color={c.statusWarning} /> : null}
                    {skill.fileCount > 1 ? <TagPill c={c} label={`${skill.fileCount} files`} /> : null}
                    <TagPill c={c} label={formatBytes(skill.totalBytes)} />
                  </View>
                  <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                    {skill.description || "No description in frontmatter."}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <PillButton
                    c={c}
                    icon="Pencil"
                    label={isLoading ? "Loading…" : "Edit"}
                    variant="surface"
                    size="xs"
                    disabled={busy || loadingName !== null}
                    onPress={() => void openEditModal(skill)}
                  />
                  <PillButton
                    c={c}
                    icon="Trash2"
                    variant="outline"
                    size="xs"
                    accessibilityLabel={`Delete ${skill.name}`}
                    disabled={busy || loadingName !== null}
                    onPress={() => { setDeleteTarget(skill); setDeleteErr(null); }}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}

      <Modal
        title={editorMode === "edit" ? `Edit skill: ${editName}` : "New Worker skill"}
        open={editorMode !== null}
        onOpenChange={(open) => { if (!open && !saveMut.isPending) closeEditor(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {editErr ? (
              <View style={{ ...cardStyle(c, c.statusDanger), flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon name="AlertTriangle" size={14} color={c.statusDanger} />
                <Text style={{ color: c.statusDanger, fontSize: 12, flex: 1 }}>{editErr}</Text>
              </View>
            ) : null}

            <ScrollView style={{ maxHeight: layout.compact ? 380 : 460, ...scrollPadStyle }} contentContainerStyle={scrollContentStyle}>
              {editorMode === "new" ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Skill name</Text>
                  <TextInput
                    value={editName}
                    onChangeText={(v) => {
                      const nextSlug = v.trim().toLowerCase() || "my-skill";
                      setEditName(v);
                      setEditContent((cur) => setSkillFrontmatterName(cur, nextSlug));
                      if (editErr) setEditErr(null);
                    }}
                    placeholder="my-skill"
                    placeholderTextColor={c.foregroundMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!saveMut.isPending}
                    style={textInputStyle(c)}
                  />
                </View>
              ) : null}

              <View style={{ gap: 4 }}>
                <CompactSwitch
                  c={c}
                  label="Automatic invocation"
                  value={parseSkillAutoInvoke(editContent)}
                  disabled={saveMut.isPending}
                  onValueChange={(next) => {
                    setEditContent((cur) => setSkillAutoInvoke(cur, next));
                    if (editErr) setEditErr(null);
                  }}
                />
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  When disabled, manual only via slash command.
                </Text>
              </View>

              <View style={{ gap: 6 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>SKILL.md</Text>
                <TextInput
                  value={editContent}
                  onChangeText={(v) => { setEditContent(v); if (editErr) setEditErr(null); }}
                  placeholder={"---\nname: my-skill\ndescription: ...\n---"}
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  multiline
                  numberOfLines={12}
                  textAlignVertical="top"
                  editable={!saveMut.isPending}
                  style={{ ...textInputStyle(c, 12), minHeight: 200, maxHeight: 280 }}
                />
                {editorMode === "edit" ? (
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                    Edits SKILL.md only. Extra files are kept as-is and updated via Import.
                  </Text>
                ) : null}
              </View>

              {editorMode === "edit" && editExtraFiles.length > 0 ? (
                <View style={{ ...cardStyle(c), gap: 4 }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                    Read-only extra files ({editExtraFiles.length})
                  </Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                    {editExtraFiles.join(", ")}
                  </Text>
                </View>
              ) : null}
            </ScrollView>

            <View style={{ flexDirection: "row", gap: 10 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={saveMut.isPending} onPress={closeEditor} />
              <PillButton
                c={c}
                label={saveMut.isPending ? "Saving…" : "Save skill"}
                variant="primary"
                size="md"
                flex
                disabled={saveMut.isPending}
                onPress={submitSave}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title="Import skill"
        open={importOpen}
        onOpenChange={(open) => { if (!open && !importMut.isPending) setImportOpen(false); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {importErr ? (
              <View style={{ ...cardStyle(c, c.statusDanger), flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon name="AlertTriangle" size={14} color={c.statusDanger} />
                <Text style={{ color: c.statusDanger, fontSize: 12, flex: 1 }}>{importErr}</Text>
              </View>
            ) : null}

            <ScrollView style={{ maxHeight: layout.compact ? 380 : 460, ...scrollPadStyle }} contentContainerStyle={scrollContentStyle}>
              {forges.length > 0 ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <PillButton
                    c={c}
                    icon="Globe"
                    label="GitHub (public)"
                    variant={importMode === "github" ? "primary" : "surface"}
                    size="xs"
                    flex
                    disabled={importMut.isPending}
                    onPress={() => { setImportMode("github"); setImportErr(null); }}
                  />
                  <PillButton
                    c={c}
                    icon="GitBranch"
                    label="Configured forge"
                    variant={importMode === "forge" ? "primary" : "surface"}
                    size="xs"
                    flex
                    disabled={importMut.isPending}
                    onPress={() => { setImportMode("forge"); setImportErr(null); }}
                  />
                </View>
              ) : null}

              {importMode === "github" ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>GitHub source</Text>
                  <TextInput
                    value={importSource}
                    onChangeText={(v) => { setImportSource(v); if (importErr) setImportErr(null); }}
                    placeholder="owner/repo/skills/my-skill or https://github.com/..."
                    placeholderTextColor={c.foregroundMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!importMut.isPending}
                    style={textInputStyle(c)}
                  />
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                    owner/repo/path, folder URL, or raw SKILL.md. Replaces existing.
                  </Text>
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Forge</Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {forges.map((f) => {
                        const active = selectedForge === f;
                        return (
                          <Pressable
                            key={f}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            disabled={importMut.isPending}
                            onPress={() => { setImportForge(f); if (importErr) setImportErr(null); }}
                            style={({ pressed }) => ({
                              backgroundColor: active ? c.accent : c.surface2,
                              borderColor: active ? c.accent : c.border,
                              borderWidth: 1,
                              borderRadius: 999,
                              paddingHorizontal: 12,
                              paddingVertical: 6,
                              opacity: importMut.isPending ? 0.5 : pressed ? 0.8 : 1,
                            })}
                          >
                            <Text style={{ color: active ? c.accentForeground : c.foreground, fontSize: 12, fontWeight: active ? "600" : "500" }}>
                              {forgeLabel(f)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  <View style={{ gap: 6 }}>
                    <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Repository</Text>
                    <TextInput
                      value={importRepo}
                      onChangeText={(v) => { setImportRepo(v); if (importErr) setImportErr(null); }}
                      placeholder="owner/repo"
                      placeholderTextColor={c.foregroundMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!importMut.isPending}
                      style={textInputStyle(c)}
                    />
                  </View>

                  <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
                    <View style={{ flex: 2, gap: 6 }}>
                      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Subpath (optional)</Text>
                      <TextInput
                        value={importPath}
                        onChangeText={(v) => { setImportPath(v); if (importErr) setImportErr(null); }}
                        placeholder="skills/my-skill"
                        placeholderTextColor={c.foregroundMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={!importMut.isPending}
                        style={textInputStyle(c)}
                      />
                    </View>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Branch / tag</Text>
                      <TextInput
                        value={importRef}
                        onChangeText={(v) => { setImportRef(v); if (importErr) setImportErr(null); }}
                        placeholder="default"
                        placeholderTextColor={c.foregroundMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={!importMut.isPending}
                        style={textInputStyle(c)}
                      />
                    </View>
                  </View>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                    Clones via git-broker SSH (supports private repos). Replaces existing.
                  </Text>
                </View>
              )}

              <View style={{ gap: 6 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Custom name (optional)</Text>
                <TextInput
                  value={importName}
                  onChangeText={(v) => { setImportName(v); if (importErr) setImportErr(null); }}
                  placeholder="Defaults to folder name"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!importMut.isPending}
                  style={textInputStyle(c)}
                />
              </View>

              <View style={{ gap: 4 }}>
                <CompactSwitch
                  c={c}
                  label="Automatic invocation"
                  value={allowAutoInvoke}
                  disabled={importMut.isPending}
                  onValueChange={setAllowAutoInvoke}
                />
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  When disabled, manual only via slash command.
                </Text>
              </View>
            </ScrollView>

            <View style={{ flexDirection: "row", gap: 10 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={importMut.isPending} onPress={() => setImportOpen(false)} />
              <PillButton
                c={c}
                label={importMut.isPending ? "Importing…" : "Import"}
                variant="primary"
                size="md"
                flex
                disabled={importMut.isPending}
                onPress={submitImport}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={deleteTarget ? `Delete ${deleteTarget.name}` : "Delete skill"}
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open && !deleteMut.isPending) { setDeleteTarget(null); setDeleteErr(null); } }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            {deleteErr ? (
              <View style={{ ...cardStyle(c, c.statusDanger), flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon name="AlertTriangle" size={14} color={c.statusDanger} />
                <Text style={{ color: c.statusDanger, fontSize: 12, flex: 1 }}>{deleteErr}</Text>
              </View>
            ) : null}
            <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
              Remove {deleteTarget?.name} from shared Worker skills? Active Workers stop seeing it on their next session.
            </Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={deleteMut.isPending} onPress={() => { setDeleteTarget(null); setDeleteErr(null); }} />
              <PillButton
                c={c}
                label={deleteMut.isPending ? "Deleting…" : "Delete"}
                variant="danger"
                size="md"
                flex
                disabled={deleteMut.isPending}
                onPress={() => deleteTarget && deleteMut.mutate(deleteTarget.name)}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </ScrollView>
  );
}
