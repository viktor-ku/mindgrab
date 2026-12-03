import { z } from "zod";
import {
  isProjectId,
  LIMITS,
  projectForest,
  SCHEMA_VERSION,
} from "./project-document";
import type { ProjectDocument, DocumentView } from "./project-document";
import { escapeLine } from "./outline-text";
import { isNodeColor } from "./node-colors";
import type { NodeColor } from "./node-colors";
import {
  LinkStyleSchema,
  PickableColorSchema,
  QuickColorsSchema,
  SavingPreferencesSchema,
} from "./preferences";
import type {
  ColorPreferences,
  LinkStyle,
  SavingPreferences,
} from "./preferences";

export const PROJECT_FILE_FORMAT = "mindgrab-project";
// 5 added Tailwind shade colors and the map's color choices, 6 the space kept
// where ideas were deleted, 7 the map's connection style, 8 ideas that stand
// for other maps, 9 the map's own id; earlier apps cannot read them, so they
// report the version instead of damage.
export const PROJECT_FILE_VERSION = 9;
export const PROJECT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const PROJECT_FILE_MAX_DEPTH = 100;

export interface ProjectFileNode {
  id: string;
  text: string;
  note?: string;
  color: NodeColor;
  position?: { x: number; y: number };
  gap?: number;
  endGap?: number;
  // The id of the map this idea stands for.
  map?: string;
  children: ProjectFileNode[];
}

// Viewport state is a local preference.
export interface ViewportPreference {
  left: number;
  top: number;
  zoom: number;
  anchor?: { id: string; centerY: number };
  // Folded branches in this browser; ids of nodes that no longer exist are ignored.
  collapsed?: string[];
}

export interface ProjectFile {
  format: typeof PROJECT_FILE_FORMAT;
  version: typeof PROJECT_FILE_VERSION;
  project: {
    // The map's own id, so links to it from other backups still lead to it
    // when both are imported. Backups before version 9 lack it.
    id?: string;
    name: string;
    nodes: ProjectFileNode[];
  };
  preferences?: {
    // Older backups say where the map was kept; maps now follow preferences.
    saving?: SavingPreferences;
    // How the map looked: its own preferences, or those for all maps.
    colors?: ColorPreferences;
    links?: LinkStyle;
    viewport?: { left: number; top: number; zoom: number };
    anchor?: { id: string; centerY: number };
  };
}

export class ProjectFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectFileError";
  }
}

const PositionSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
});
const GapSchema = z.number().finite().nonnegative().max(LIMITS.gap);
const ViewportSchema = z.strictObject({
  left: z.number().finite(),
  top: z.number().finite(),
  // The editor zooms out to 10% to fit large maps; backups keep that view.
  zoom: z.number().finite().min(0.1).max(2.5),
});
const ColorsSchema = z.strictObject({
  quick: QuickColorsSchema,
  newIdeas: PickableColorSchema,
});
const AnchorSchema = z.strictObject({
  id: z.string().min(1),
  centerY: z.number().finite(),
});

// Text must be valid Unicode: a lone surrogate cannot be stored or synced.
const wellFormed = (value: string) =>
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    value,
  );
const WELL_FORMED = "Text contains an invalid character.";

// A map id as the app writes it, lowercase; one in capitals, as from a hand
// edit, names the same map.
const ProjectIdSchema = z
  .string()
  .transform((id) => id.toLowerCase())
  .refine(isProjectId);

function nodeSchema(depth: number): z.ZodType<ProjectFileNode> {
  return z.lazy(() =>
    z.strictObject({
      id: z.string().min(1).max(128),
      text: z.string().max(LIMITS.text).refine(wellFormed, WELL_FORMED),
      note: z
        .string()
        .refine(wellFormed, WELL_FORMED)
        .refine(
          (note) => note.length <= LIMITS.note,
          `Note must be at most ${LIMITS.note} UTF-16 units.`,
        )
        .optional(),
      color: z.custom<NodeColor>(isNodeColor, "Invalid node color."),
      position: PositionSchema.optional(),
      gap: GapSchema.optional(),
      endGap: GapSchema.optional(),
      // A link that isn't a map id is dropped: the idea comes back as a
      // plain idea instead of the whole backup being refused.
      map: ProjectIdSchema.optional().catch(undefined),
      children:
        depth < PROJECT_FILE_MAX_DEPTH
          ? z.array(nodeSchema(depth + 1))
          : z.array(z.never()),
    }),
  );
}

const PortableProjectSchema = z
  .strictObject({
    format: z.literal(PROJECT_FILE_FORMAT),
    version: z.literal(PROJECT_FILE_VERSION),
    project: z.strictObject({
      // An id that isn't a map id is dropped: the map imports under a new one.
      id: ProjectIdSchema.optional().catch(undefined),
      name: z
        .string()
        .refine((name) => name.trim().length > 0, "Project name is required.")
        .refine(wellFormed, WELL_FORMED)
        .refine(
          (name) => new TextEncoder().encode(name).length <= LIMITS.nameBytes,
          `Project name must be at most ${LIMITS.nameBytes} bytes.`,
        ),
      nodes: z.array(nodeSchema(1)),
    }),
    preferences: z
      .strictObject({
        saving: SavingPreferencesSchema.optional(),
        colors: ColorsSchema.optional(),
        links: LinkStyleSchema.optional(),
        viewport: ViewportSchema.optional(),
        anchor: AnchorSchema.optional(),
      })
      .optional(),
  })
  .superRefine((file, context) => {
    const ids = new Set<string>();
    const visit = (nodes: ProjectFileNode[]) => {
      for (const node of nodes) {
        if (ids.has(node.id))
          context.addIssue({
            code: "custom",
            message: "Node IDs must be unique.",
          });
        ids.add(node.id);
        visit(node.children);
      }
    };
    visit(file.project.nodes);
    const anchor = file.preferences?.anchor;
    if (anchor && !ids.has(anchor.id))
      context.addIssue({
        code: "custom",
        message: "Viewport anchor must reference a project node.",
      });
  });

function checkedFile(value: unknown): ProjectFile {
  // Bound traversal before recursive schema validation, even for hostile files.
  const roots = (value as ProjectFile | undefined)?.project?.nodes;
  if (Array.isArray(roots)) {
    const pending = [{ nodes: roots, depth: 1 }];
    let count = 0;
    for (let branch = pending.pop(); branch; branch = pending.pop()) {
      if (branch.nodes.length && branch.depth > PROJECT_FILE_MAX_DEPTH)
        throw new ProjectFileError("Node nesting exceeds 100 levels.");
      count += branch.nodes.length;
      if (count > LIMITS.nodes)
        throw new ProjectFileError(
          "A project can contain at most 10000 nodes.",
        );
      for (const node of branch.nodes)
        if (node && Array.isArray(node.children))
          pending.push({ nodes: node.children, depth: branch.depth + 1 });
    }
  }
  const parsed = PortableProjectSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (at ${issue.path.join(".")})` : "";
    throw new ProjectFileError(
      `This Mindgrab backup is damaged: ${issue?.message ?? "invalid content"}${where}.`,
    );
  }
  return parsed.data;
}

export function projectFileFromContent(
  content: DocumentView,
  preferences?: ProjectFile["preferences"],
  id?: string,
): ProjectFile {
  const anchor = preferences?.anchor;
  const localPreferences = {
    // An older map that has not been opened since keeps them in its document.
    ...(content.legacy?.colors && { colors: content.legacy.colors }),
    ...(content.legacy?.links && { links: content.legacy.links }),
    ...preferences,
    // A deleted layout anchor is only a stale local preference.
    anchor:
      anchor && content.nodes.some((node) => node.id === anchor.id)
        ? anchor
        : undefined,
  };
  return checkedFile({
    format: PROJECT_FILE_FORMAT,
    version: PROJECT_FILE_VERSION,
    project: {
      ...(id && { id }),
      name: content.name,
      nodes: projectForest(content),
    },
    ...(localPreferences && { preferences: localPreferences }),
  });
}

export function serializeProjectFile(
  content: DocumentView,
  preferences?: ProjectFile["preferences"],
  id?: string,
): string {
  const file = projectFileFromContent(content, preferences, id);
  const json = `${JSON.stringify(file, null, 2)}\n`;
  if (new TextEncoder().encode(json).length > PROJECT_FILE_MAX_BYTES)
    throw new ProjectFileError("Project file exceeds the 10 MiB size limit.");
  return json;
}

export function parseProjectFile(json: string): ProjectFile {
  if (new TextEncoder().encode(json).length > PROJECT_FILE_MAX_BYTES)
    throw new ProjectFileError("Project file exceeds the 10 MiB size limit.");
  if (!json.trim()) throw new ProjectFileError("The file is empty.");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    // Outline exports are Markdown; their text pastes into a map instead.
    if (/^\s*([#>*+-]|\d+[.)])\s/.test(json))
      throw new ProjectFileError(
        "This looks like a Markdown outline, not a backup. Copy its text and paste it into a map instead.",
      );
    throw new ProjectFileError("Project file is not valid JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ProjectFileError("Project file must contain a JSON object.");
  const header = value as { format?: unknown; version?: unknown };
  if (header.format !== PROJECT_FILE_FORMAT)
    throw new ProjectFileError("File is not a Mindgrab project.");
  if (
    ![3, 4, 5, 6, 7, 8, PROJECT_FILE_VERSION].includes(header.version as number)
  )
    throw new ProjectFileError(
      `Unsupported Mindgrab project version: ${String(header.version)}.`,
    );
  return checkedFile({ ...value, version: PROJECT_FILE_VERSION });
}

export function prepareProjectImport(input: ProjectFile) {
  const file = checkedFile(input);
  const ids = new Map<string, string>();
  const addIds = (nodes: ProjectFileNode[]) => {
    for (const node of nodes) {
      ids.set(node.id, crypto.randomUUID());
      addIds(node.children);
    }
  };
  addIds(file.project.nodes);

  const nodes: DocumentView["nodes"] = [];
  const add = (
    branch: ProjectFileNode[],
    parent: string | null,
    depth: number,
  ) => {
    for (const node of branch) {
      const id = ids.get(node.id)!;
      nodes.push({
        id,
        parent,
        children: node.children.map((child) => ids.get(child.id)!),
        depth,
        text: node.text,
        note: node.note ?? "",
        position: node.position ? { ...node.position } : null,
        ...(node.gap && { gap: node.gap }),
        ...(node.endGap && { endGap: node.endGap }),
        ...(node.map && { map: node.map }),
        color: node.color,
      });
      add(node.children, id, depth + 1);
    }
  };
  add(file.project.nodes, null, 0);
  const content: DocumentView = {
    format: "mindgrab-loro-v1",
    schemaVersion: SCHEMA_VERSION,
    name: file.project.name,
    roots: file.project.nodes.map((node) => ids.get(node.id)!),
    nodes,
  };
  const preferences = file.preferences && {
    ...file.preferences,
    ...(file.preferences.anchor && {
      anchor: {
        ...file.preferences.anchor,
        id: ids.get(file.preferences.anchor.id) as string,
      },
    }),
  };
  // The map's own id, which the import keeps when it is free.
  return { content, preferences, id: file.project.id };
}

export function exportProjectDocument(
  doc: ProjectDocument,
  preferences?: ProjectFile["preferences"],
) {
  // Rust returns a detached view synchronously before any awaits.
  return serializeProjectFile(doc.view(), preferences, doc.id);
}

type OpenFilePicker = (options: {
  types: { description: string; accept: Record<string, string[]> }[];
  multiple: false;
}) => Promise<{ getFile(): Promise<File> }[]>;

type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{
  createWritable(): Promise<{
    write(data: string | Blob): Promise<void>;
    close(): Promise<void>;
  }>;
}>;

const JSON_FILE_TYPE = [
  {
    description: "Mindgrab backup",
    accept: { "application/json": [".mindgrab.json", ".json"] },
  },
];

const MARKDOWN_FILE_TYPE = [
  { description: "Markdown outline", accept: { "text/markdown": [".md"] } },
];
const IMAGE_FILE_TYPES = {
  png: [{ description: "PNG image", accept: { "image/png": [".png"] } }],
  svg: [{ description: "SVG image", accept: { "image/svg+xml": [".svg"] } }],
};

function safeFileName(name: string): string {
  return Array.from(name, (character) =>
    /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32
      ? "-"
      : character,
  ).join("");
}

export async function readProjectFile(): Promise<File | undefined> {
  const picker = (window as Window & { showOpenFilePicker?: OpenFilePicker })
    .showOpenFilePicker;
  if (picker) {
    const [handle] = await picker.call(window, {
      types: JSON_FILE_TYPE,
      multiple: false,
    });
    return handle?.getFile();
  }

  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".mindgrab.json,.json,application/json";
    input.addEventListener("change", () => resolve(input.files?.[0]));
    input.addEventListener("cancel", () => resolve(undefined));
    input.click();
  });
}

export function writeProjectFile(fileName: string, json: string) {
  return writeFile(
    `${safeFileName(fileName)}.mindgrab.json`,
    json,
    "application/json",
    JSON_FILE_TYPE,
  );
}

export function writeMarkdownFile(
  fileName: string,
  markdown: string | Promise<string>,
) {
  return writeFile(
    `${safeFileName(fileName)}.md`,
    markdown,
    "text/markdown",
    MARKDOWN_FILE_TYPE,
  );
}

// The image can still be rendering: the save dialog opens straight away,
// while the press still counts as one, and the file is written once it's ready.
export function writeImageFile(
  fileName: string,
  format: "png" | "svg",
  image: Promise<Blob>,
) {
  return writeFile(
    `${safeFileName(fileName)}.${format}`,
    image,
    format === "png" ? "image/png" : "image/svg+xml",
    IMAGE_FILE_TYPES[format],
  );
}

// A readable outline of every node, folded or not. Nested list items keep the
// hierarchy; line breaks inside a node continue its list item.
interface OutlineNode {
  id: string;
  note?: string;
  // The map a map idea stands for.
  map?: string;
  next?: readonly OutlineNode[];
}

// What an outline says about a linked map: its current name, and its
// view-only link when it has one.
export interface MarkdownMapLink {
  name: string;
  url?: string;
}

export function projectMarkdown(
  name: string,
  roots: readonly OutlineNode[],
  text: (id: string) => string,
  note?: (id: string) => string,
  // A linked map that is gone or not read yet is left out: its idea is
  // written as plain text.
  linkedMap: (map: string) => MarkdownMapLink | undefined = () => undefined,
) {
  // The title is one heading line, whatever the name contains.
  const title = oneLine(name) || "Untitled map";
  const lines = [`# ${escapeMarkdown(title)}`, ""];
  const visit = (nodes: readonly OutlineNode[], depth: number) => {
    for (const node of nodes) {
      const indent = "  ".repeat(depth);
      const [first = "", ...rest] = (text(node.id).trim() || "New idea").split(
        /\r?\n/,
      );
      const map = node.map === undefined ? undefined : linkedMap(node.map);
      lines.push(
        `${indent}- ${map ? mapItem(first, map) : escapeMarkdown(first)}`,
      );
      for (const line of rest)
        lines.push(`${indent}  ${escapeMarkdown(line)}`.trimEnd());
      const details = note ? note(node.id) : node.note;
      if (details)
        for (const line of details.split(/\r?\n/))
          lines.push(`${indent}  > ${escapeMarkdown(line)}`.trimEnd());
      visit(node.next ?? [], depth + 1);
    }
  };
  visit(roots, 0);
  return `${lines.join("\n")}\n`;
}

const oneLine = (value: string) => value.replace(/\s*[\r\n]+\s*/g, " ").trim();

// A map idea links to its map's view-only link when it has one:
// `[Cooking](https://…/s/…)`. Otherwise an arrow names the map, unless the
// idea's text already does: `Cooking → Recipes`, or `Recipes →`.
function mapItem(text: string, map: MarkdownMapLink) {
  if (map.url)
    return `[${text.trim().replace(/[\\[\]]/g, "\\$&")}](${map.url})`;
  const mapName = oneLine(map.name);
  return mapName.toLocaleLowerCase() === text.trim().toLocaleLowerCase()
    ? `${escapeMarkdown(text)} →`
    : `${escapeMarkdown(text)} → ${mapName}`;
}

// Leading headings, quotes, bullets, checkboxes and numbers would change the
// outline structure when pasted back; leading spaces are dropped by pasting.
const escapeMarkdown = (line: string) => escapeLine(line.trimStart());

async function writeFile(
  suggestedName: string,
  contents: string | Blob | Promise<string | Blob>,
  type: string,
  types: { description: string; accept: Record<string, string[]> }[],
): Promise<void> {
  const picker = (window as Window & { showSaveFilePicker?: SaveFilePicker })
    .showSaveFilePicker;
  // Closing the save dialog leaves the contents unread; their failure then
  // has nobody to report to.
  if (contents instanceof Promise) contents.catch(() => {});
  if (picker) {
    const handle = await picker.call(window, { suggestedName, types });
    const data = await contents;
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
    return;
  }

  const url = URL.createObjectURL(new Blob([await contents], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = suggestedName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
