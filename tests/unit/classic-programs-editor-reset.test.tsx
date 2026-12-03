/** @vitest-environment jsdom */
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProgramsEditor } from "@/components/admin/programs/useProgramsEditor";
import type { ProgramPreviews } from "@/components/admin/programs/program-previews";

// The preview frame is not under test. It hands its onReady to the test, which reports the preview ready after mount.
const frame = vi.hoisted(() => ({ onReady: null as ((ready: boolean) => void) | null }));
vi.mock("@/components/admin/ProgramCanvasFrame", () => ({
  default: ({ onReady }: { onReady?: (ready: boolean) => void }) => {
    if (onReady) frame.onReady = onReady;
    return null;
  },
}));
vi.mock("@/components/admin/ui/useDelayedLoading", () => ({
  useDelayedLoading: () => ({ phase: "content", showSkeleton: false, showContent: true }),
}));
// No guard provider: switching to a new program continues at once.
vi.mock("@/components/admin/ui/useUnsavedGuard", () => ({
  useUnsavedGuard: () => (target: { continue: () => void }) => { target.continue(); return true; },
}));
// Dialogs render their content while open, without the modal layer.
vi.mock("@/components/admin/ui/AdminDialog", () => ({
  AdminDialog: ({ open, title, children, footer }: { open: boolean; title: ReactNode; children: ReactNode; footer?: ReactNode }) =>
    open ? <div data-dialog="" aria-label={typeof title === "string" ? title : undefined}>{children}{footer}</div> : null,
  AdminDialogFooter: ({ primary, children }: { primary?: ReactNode; children?: ReactNode }) => <div>{children}{primary}</div>,
}));
vi.mock("@/components/admin/ui/AdminConfirmDialog", () => ({ AdminConfirmDialog: () => null }));
vi.mock("@/components/admin/programs/ProgramFields", () => ({
  ProgramFields: ({ section }: { section: string }) => <div data-program-fields={section} />,
}));
vi.mock("@/components/admin/programs/ProgramsCopyFields", () => ({ ProgramsCopyFields: () => null }));

import { ClassicProgramsEditor } from "@/components/admin/programs/ClassicProgramsEditor";

type EditorOptions = { dirty?: boolean; error?: string | null; activeTab?: string };

const actions = { saveAll: vi.fn(), discardAll: vi.fn(), discardProgramConflict: vi.fn() };
const view = { startCreate: vi.fn(), selectProgram: vi.fn() };
const selectTab = vi.fn();
const newDraft = {
  id: null, slug: "", displayTitle: "", navLabel: "", status: "active", sortOrder: 0,
  kicker: "", summary: "", body: "", highlights: [] as string[], layoutVariant: "statement_band" as const,
  heroMediaAssetId: null, detailMediaAssetId: null, heroMediaPreviewUrl: "", detailMediaPreviewUrl: "",
  externalCtaLabel: "", externalCtaHref: "", registrationFormId: null, registrationEnabled: false,
  registrationEyebrow: "", registrationHeadline: "", registrationBody: "", registrationPendingBody: "",
  registrationPendingLabel: "",
};
const previews = { directory: () => null, detail: () => null } as unknown as ProgramPreviews;

function makeEditor({ dirty = false, error = null, activeTab = "content" }: EditorOptions = {}): ProgramsEditor {
  return {
    program: {
      dirty, unconfirmedProgram: null, draft: newDraft, derivedSlugForNewProgram: () => "new-program",
      editorLocked: false, saving: false, activeTab, errors: {}, selectTab, programConflict: null, updateDraft: vi.fn(),
      resolveProgramConflict: vi.fn(),
    },
    copy: {
      pageCopyDirty: false, pageCopySaving: false, pageCopyError: null, pageCopy: {}, activePageCopySection: "pageHeader",
      selectPageCopySection: vi.fn(),
    },
    directory: {
      managementDirty: false, unconfirmedManagement: null, programs: [], managementSaving: false, managementConflict: null,
      managementError: null, programFilter: "", setProgramFilter: vi.fn(), canReorderPrograms: true, filteredPrograms: [],
      toggleProgramVisibility: vi.fn(), persistProgramOrder: vi.fn(), applyDirectory: vi.fn(), setManagementError: vi.fn(),
    },
    state: { pickerPending: false, hasOwnedUploads: false, cleanupError: null, batchSaving: false, loading: false, error },
    media: { uploadingRole: null, uploadingGallery: false },
    policy: { hidesPageCopyEditor: false, hidesProgramCreation: false },
    view,
    preview: { previewProgram: { slug: "" }, previewOtherPrograms: [] },
    actions,
  } as unknown as ProgramsEditor;
}

let container: HTMLDivElement;
let root: Root;

function render(editor: ProgramsEditor) {
  act(() => root.render(<React.StrictMode><ClassicProgramsEditor editor={editor} previews={previews} /></React.StrictMode>));
}

async function mount(editor: ProgramsEditor) {
  render(editor);
  await act(async () => { frame.onReady?.(true); });
}

async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}

function button(label: string) {
  const found = [...container.querySelectorAll("button")].find(element => element.textContent === label);
  if (!found) throw new Error(`No button "${label}"`);
  return found;
}

const discardedNotice = () => [...container.querySelectorAll('[role="status"]')].find(element => element.textContent === "Changes discarded");
const pane = () => container.querySelector("[data-program-editor-pane]");
const currentSection = () => container.querySelector('nav[aria-label="Program editor sections"] [aria-current="true"]')?.textContent;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  frame.onReady = null;
  actions.discardAll.mockReset();
  view.startCreate.mockReset();
  selectTab.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ClassicProgramsEditor during-render resets", () => {
  it("hides the discarded notice once the editor becomes dirty again", async () => {
    let finishDiscard!: () => void;
    actions.discardAll.mockImplementation(() => new Promise<void>(resolve => { finishDiscard = resolve; }));
    await mount(makeEditor({ dirty: true }));

    await click(button("Discard"));
    expect(actions.discardAll).toHaveBeenCalledTimes(1);
    await act(async () => { finishDiscard(); });
    // The discard applied: the editor is clean and the notice shows.
    render(makeEditor({ dirty: false }));
    expect(discardedNotice()).toBeDefined();

    // The owner types again: the notice must go away with no save or discard.
    render(makeEditor({ dirty: true }));
    expect(discardedNotice()).toBeUndefined();
  });

  it("moves the open program pane to the active tab when a save error arrives", async () => {
    await mount(makeEditor());
    await click(button("Add a program"));
    expect(view.startCreate).toHaveBeenCalledTimes(1);
    expect(pane()?.getAttribute("data-program-editor-pane")).toBe("content");
    expect(currentSection()).toBe("Basics");

    // The save failed on a field in the Visibility tab: the pane must follow it.
    render(makeEditor({ error: "Choose whether families can see this program.", activeTab: "visibility" }));
    expect(pane()?.getAttribute("data-program-editor-pane")).toBe("visibility");
    expect(currentSection()).toBe("Visibility");
  });
});
