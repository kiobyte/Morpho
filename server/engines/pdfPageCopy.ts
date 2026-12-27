import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFObject,
  PDFObjectCopier,
  PDFPage,
  PDFPageLeaf,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';

const N = (name: string): PDFName => PDFName.of(name);

/** Removes objects nothing refers to any more. */
export function dropUnreachableObjects(doc: PDFDocument): void {
  const { context } = doc;
  const reachable = new Set<PDFRef>();
  const pending: PDFObject[] = [context.trailerInfo.Root, context.trailerInfo.Info].filter(
    (o): o is PDFObject => o !== undefined
  );
  while (pending.length > 0) {
    const obj = pending.pop()!;
    if (obj instanceof PDFRef) {
      if (reachable.has(obj)) continue;
      reachable.add(obj);
      const target = context.lookup(obj);
      if (target) pending.push(target);
    } else if (obj instanceof PDFArray) {
      pending.push(...obj.asArray());
    } else if (obj instanceof PDFDict) {
      pending.push(...obj.values());
    } else if (obj instanceof PDFStream) {
      pending.push(obj.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reachable.has(ref)) context.delete(ref);
  }
}

function fieldName(field: PDFDict): string {
  const name = field.lookup(N('T'));
  return name instanceof PDFString || name instanceof PDFHexString ? name.decodeText() : '';
}

const MAX_FIELD_DEPTH = 32;

/** A field or widget in the form of a source document. */
class FieldNode {
  /** The field listed in the form itself that this one belongs to. */
  readonly top: FieldNode;

  constructor(
    readonly ref: PDFObject,
    readonly dict: PDFDict,
    readonly kids: PDFArray | undefined,
    readonly parent: FieldNode | null,
    readonly position: number
  ) {
    this.top = parent?.top ?? this;
  }
}

interface FieldTree {
  nodes: Map<PDFObject, FieldNode>;
  /** Top fields that loop, share parts with others or are nested too deep. Always copied whole and sorted out there. */
  damaged: Set<FieldNode>;
}

const fieldTrees = new WeakMap<PDFDocument, FieldTree>();

/** Reads where every widget hangs in the form. Splitting asks for this once per page, so it is kept with the document. */
function fieldTreeOf(source: PDFDocument): FieldTree {
  const known = fieldTrees.get(source);
  if (known) return known;
  const tree: FieldTree = { nodes: new Map(), damaged: new Set() };
  const visit = (ref: PDFObject, position: number, parent: FieldNode | null, depth: number): void => {
    const dict = source.context.lookup(ref);
    if (!(dict instanceof PDFDict)) return;
    const kids = dict.lookup(N('Kids'));
    const node = new FieldNode(ref, dict, kids instanceof PDFArray ? kids : undefined, parent, position);
    const seen = tree.nodes.get(ref);
    if (seen) tree.damaged.add(seen.top);
    if (seen || depth > MAX_FIELD_DEPTH || dict instanceof PDFPageLeaf) {
      tree.damaged.add(node.top);
      return;
    }
    tree.nodes.set(ref, node);
    node.kids?.asArray().forEach((kid, i) => visit(kid, i, node, depth + 1));
  };
  const form = source.catalog.lookup(N('AcroForm'));
  const fields = form instanceof PDFDict ? form.lookup(N('Fields')) : undefined;
  if (fields instanceof PDFArray) fields.asArray().forEach((field, i) => visit(field, i, null, 0));
  fieldTrees.set(source, tree);
  return tree;
}

/** The fields that lead to a widget on one of these pages, each with those of its kids that do. Top fields: under null. */
function fieldsShownOn(pages: PDFPage[], { nodes, damaged }: FieldTree): Map<FieldNode | null, Set<FieldNode>> {
  const shown = new Map<FieldNode | null, Set<FieldNode>>([[null, new Set(damaged)]]);
  for (const page of pages) {
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (const ref of annots.asArray()) {
      let node: FieldNode | null = nodes.get(ref) ?? null;
      if (!node || node.kids || damaged.has(node.top)) continue;
      while (node) {
        const siblings = shown.get(node.parent);
        if (!siblings) shown.set(node.parent, new Set([node]));
        else if (siblings.has(node)) break;
        else siblings.add(node);
        node = node.parent;
      }
    }
  }
  return shown;
}

interface Bookmark {
  title: string;
  /** Where it leads, already in the new document. */
  target?: { key: 'Dest' | 'A'; value: PDFObject };
  kids: Bookmark[];
}

const MAX_BOOKMARKS = 20_000;

function textOf(value: PDFObject | undefined): string {
  return value instanceof PDFString || value instanceof PDFHexString || value instanceof PDFName ? value.decodeText() : '';
}

/** One of the lists of the document that lead from a name to a thing. */
function namedThings(source: PDFDocument, kind: 'Dests' | 'EmbeddedFiles'): Map<string, PDFObject> {
  const found = new Map<string, PDFObject>();
  const names = source.catalog.lookup(N('Names'));
  const pending = [names instanceof PDFDict ? names.lookup(N(kind)) : undefined];
  const seen = new Set<PDFObject>();
  while (pending.length > 0) {
    const node = pending.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const list = node.lookup(N('Names'));
    if (list instanceof PDFArray) for (let i = 0; i + 1 < list.size(); i += 2) found.set(textOf(list.lookup(i)), list.get(i + 1));
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) pending.push(kids.lookup(i));
  }
  return found;
}

const destinationsOf = new WeakMap<PDFDocument, Map<string, PDFObject>>();

/** Destinations can have a name, which leads to the page through one of two lists of the document. */
function namedDestinations(source: PDFDocument): Map<string, PDFObject> {
  const known = destinationsOf.get(source);
  if (known) return known;
  const found = namedThings(source, 'Dests');
  const old = source.catalog.lookup(N('Dests'));
  if (old instanceof PDFDict) for (const [name, value] of old.entries()) found.set(name.decodeText(), value);
  destinationsOf.set(source, found);
  return found;
}

/** Whether somebody signed the document. The signature stops being valid as soon as anything is changed. */
export function isSigned({ context, catalog }: PDFDocument): boolean {
  const permissions = catalog.lookup(N('Perms'));
  // With these Adobe lets its free reader fill in a form. Nobody has signed anything
  const usageRights = permissions instanceof PDFDict ? ['UR', 'UR3'].map((key) => permissions.lookup(N(key))) : [];
  return context
    .enumerateIndirectObjects()
    .some(([, object]) => object instanceof PDFDict && object.has(N('ByteRange')) && object.has(N('Contents')) && !usageRights.includes(object));
}

/**
 * Builds one PDF out of pages of others. Unlike pdf-lib's own copyPages this keeps form fields working and lets links
 * between copied pages point at the copies.
 */
export class PdfPageCollector {
  private readonly usedFieldNames = new Set<string>();
  private readonly bookmarks: Bookmark[] = [];
  private readonly attachments: Array<{ name: string; file: PDFObject }> = [];

  private constructor(readonly doc: PDFDocument) {}

  static async create(): Promise<PdfPageCollector> {
    return new PdfPageCollector(await PDFDocument.create());
  }

  /** `afterPage` is awaited after every page, so that a long document does not hold up everything else. */
  async addPages(source: PDFDocument, pageIndices: number[], afterPage: () => Promise<void>): Promise<void> {
    const copier = PDFObjectCopier.for(source.context, this.doc.context);
    // The copier follows every reference. Telling it in advance where pages end up keeps links and form widgets on the
    // new pages, and keeps pages that are left out (with all their content) from being dragged in through them.
    const mapped = (copier as unknown as { traversedObjects: Map<PDFObject, PDFObject> }).traversedObjects;
    const sourcePages = source.getPages();
    for (const page of sourcePages) mapped.set(page.ref, PDFNull);
    const targets = pageIndices.map((index) => ({ page: sourcePages[index], ref: this.doc.context.nextRef() }));
    for (const { page, ref } of targets) if (mapped.get(page.ref) === PDFNull) mapped.set(page.ref, ref);

    // A widget leads to its field, and the field to its widgets on all other pages. So the copier is told where fields end
    // up as well, and they are filled in after the pages, with only the kids that show.
    const shown = fieldsShownOn(targets.map(({ page }) => page), fieldTreeOf(source));
    const { context } = this.doc;
    for (const field of shown.keys()) if (field) mapped.set(field.dict, field.dict.clone(context));

    for (const { page, ref } of targets) {
      const leaf = copier.copy(page.node);
      this.doc.context.assign(ref, leaf);
      this.doc.addPage(PDFPage.of(leaf, ref, this.doc));
      await afterPage();
    }
    const copyInOrder = (fields: Set<FieldNode>): PDFObject[] =>
      [...fields].sort((a, b) => a.position - b.position).map(({ ref }) => copier.copy(ref));
    for (const [field, kids] of shown) {
      if (!field) continue;
      const copy = mapped.get(field.dict) as PDFDict;
      for (const [key, value] of field.dict.entries()) {
        const trimmed = key === N('Kids') && kids.size < field.kids!.size();
        copy.set(key, trimmed ? context.obj(copyInOrder(kids)) : copier.copy(value));
      }
    }
    this.addForm(source, copyInOrder(shown.get(null)!), copier);

    /** Where a link or bookmark leads, when that page is among the copied ones. */
    const destination = (value: PDFObject | undefined): PDFObject | undefined => {
      let found = value && source.context.lookup(value);
      if (found instanceof PDFName || found instanceof PDFString || found instanceof PDFHexString) {
        const named = namedDestinations(source).get(textOf(found));
        found = named && source.context.lookup(named);
      }
      if (found instanceof PDFDict) found = found.lookup(N('D'));
      if (!(found instanceof PDFArray) || found.size() === 0) return undefined;
      return mapped.get(found.get(0)) instanceof PDFRef ? copier.copy(found) : undefined;
    };
    for (const { ref } of targets) this.spellOutLinks(context.lookup(ref) as PDFPageLeaf, destination);
    this.addBookmarks(source, destination, copier);
    this.addLayers(source, mapped, copier);
    if (targets.length === sourcePages.length) {
      for (const [name, file] of namedThings(source, 'EmbeddedFiles')) this.attachments.push({ name, file: copier.copy(file) });
    }
  }

  async save(): Promise<Uint8Array> {
    this.writeBookmarks();
    this.writeAttachments();
    dropUnreachableObjects(this.doc);
    return this.doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  }

  /** Links can lead to a name, and the list of names stays behind in the source. */
  private spellOutLinks(page: PDFPageLeaf, destination: (value: PDFObject | undefined) => PDFObject | undefined): void {
    const annots = page.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) return;
    for (let i = 0; i < annots.size(); i++) {
      const link = annots.lookup(i);
      if (!(link instanceof PDFDict)) continue;
      const action = link.lookup(N('A'));
      const [holder, key] = action instanceof PDFDict && action.lookup(N('S')) === N('GoTo') ? [action, N('D')] : [link, N('Dest')];
      const target = holder.lookup(key);
      if (!target || target instanceof PDFArray) continue;
      const found = destination(target);
      if (found) holder.set(key, found);
    }
  }

  /** Without the list of layers, viewers show those that the author had turned off. */
  private addLayers(source: PDFDocument, mapped: Map<PDFObject, PDFObject>, copier: PDFObjectCopier): void {
    const from = source.catalog.lookup(N('OCProperties'));
    const layers = from instanceof PDFDict ? from.lookup(N('OCGs')) : undefined;
    if (!(from instanceof PDFDict) || !(layers instanceof PDFArray)) return;
    const used = layers.asArray().filter((layer) => mapped.get(layer) instanceof PDFRef);
    if (used.length === 0) return;
    const setup = from.lookup(N('D'));
    const listed = (key: string): PDFObject[] => {
      const list = setup instanceof PDFDict ? setup.lookup(N(key)) : undefined;
      return list instanceof PDFArray ? list.asArray() : [];
    };
    const startsHidden = setup instanceof PDFDict && setup.lookup(N('BaseState')) === N('OFF');
    const exceptions = new Set(listed(startsHidden ? 'ON' : 'OFF'));

    /** The tree that viewers show, without the layers that stayed behind. */
    const inUse = (entries: PDFObject[], depth = 0): PDFObject[] =>
      entries.flatMap((entry): PDFObject[] => {
        if (entry instanceof PDFRef && used.includes(entry)) return [copier.copy(entry)];
        const value = source.context.lookup(entry);
        if (value instanceof PDFString || value instanceof PDFHexString) return [copier.copy(value)];
        if (!(value instanceof PDFArray) || depth > MAX_FIELD_DEPTH) return [];
        const kept = inUse(value.asArray(), depth + 1);
        return kept.some((item) => item instanceof PDFRef || item instanceof PDFArray) ? [this.doc.context.obj(kept)] : [];
      });

    const { context } = this.doc;
    let to = this.doc.catalog.lookup(N('OCProperties'));
    if (!(to instanceof PDFDict)) {
      to = context.obj({ OCGs: [], D: { OFF: [], Order: [], Locked: [], RBGroups: [], AS: [] } });
      this.doc.catalog.set(N('OCProperties'), to);
    }
    const target = (to as PDFDict).lookup(N('D'), PDFDict);
    const add = (list: PDFArray, items: PDFObject[]): void => items.forEach((item) => list.push(item));
    add((to as PDFDict).lookup(N('OCGs'), PDFArray), used.map((layer) => copier.copy(layer)));
    add(target.lookup(N('OFF'), PDFArray), used.filter((layer) => exceptions.has(layer) !== startsHidden).map((layer) => copier.copy(layer)));
    for (const key of ['Order', 'Locked', 'RBGroups']) add(target.lookup(N(key), PDFArray), inUse(listed(key)));
    for (const entry of listed('AS')) {
      const usage = source.context.lookup(entry);
      const affected = usage instanceof PDFDict ? usage.lookup(N('OCGs')) : undefined;
      const kept = affected instanceof PDFArray ? inUse(affected.asArray()) : [];
      if (kept.length === 0) continue;
      const copy = copier.copy(usage as PDFDict).clone(context);
      copy.set(N('OCGs'), context.obj(kept));
      target.lookup(N('AS'), PDFArray).push(copy);
    }
  }

  private writeAttachments(): void {
    if (this.attachments.length === 0) return;
    const { context } = this.doc;
    const used = new Set<string>();
    const named = this.attachments.map(({ name, file }) => {
      let unique = name;
      for (let n = 2; used.has(unique); n++) unique = `${name} (${n})`;
      used.add(unique);
      return { key: PDFHexString.fromText(unique), file };
    });
    named.sort((a, b) => (a.key.asString() < b.key.asString() ? -1 : 1)); // viewers search the list by halves
    this.doc.catalog.set(N('Names'), context.obj({ EmbeddedFiles: { Names: named.flatMap(({ key, file }) => [key, file]) } }));
  }

  /** Keeps the bookmarks that lead to one of the copied pages, and the headings above them. */
  private addBookmarks(source: PDFDocument, destination: (value: PDFObject | undefined) => PDFObject | undefined, copier: PDFObjectCopier): void {
    const root = source.catalog.lookup(N('Outlines'));
    if (!(root instanceof PDFDict)) return;
    const targetOf = (item: PDFDict): Bookmark['target'] => {
      const action = item.lookup(N('A'));
      const kind = action instanceof PDFDict ? textOf(action.lookup(N('S'))) : '';
      if (kind === 'URI') return { key: 'A', value: copier.copy(action as PDFDict) };
      const value = destination(item.get(N('Dest')) ?? (kind === 'GoTo' ? (action as PDFDict).get(N('D')) : undefined));
      return value && { key: 'Dest', value };
    };
    const seen = new Set<PDFObject>();
    const read = (parent: PDFDict, depth: number): Bookmark[] => {
      const kept: Bookmark[] = [];
      let item = parent.lookup(N('First'));
      while (item instanceof PDFDict && !seen.has(item) && seen.size < MAX_BOOKMARKS) {
        seen.add(item);
        const bookmark = { title: textOf(item.lookup(N('Title'))), target: targetOf(item), kids: depth < MAX_FIELD_DEPTH ? read(item, depth + 1) : [] };
        if (bookmark.target || bookmark.kids.length > 0) kept.push(bookmark);
        item = item.lookup(N('Next'));
      }
      return kept;
    };
    this.bookmarks.push(...read(root, 0));
  }

  private writeBookmarks(): void {
    if (this.bookmarks.length === 0) return;
    const { context } = this.doc;
    const write = (parent: PDFDict, parentRef: PDFRef, bookmarks: Bookmark[], isOpen: boolean): void => {
      const refs = bookmarks.map(() => context.nextRef());
      bookmarks.forEach(({ title, target, kids }, i) => {
        const item = context.obj({ Title: PDFHexString.fromText(title), Parent: parentRef });
        if (target) item.set(N(target.key), target.value);
        if (i > 0) item.set(N('Prev'), refs[i - 1]);
        if (i < refs.length - 1) item.set(N('Next'), refs[i + 1]);
        context.assign(refs[i], item);
        if (kids.length > 0) write(item, refs[i], kids, false);
      });
      parent.set(N('First'), refs[0]);
      parent.set(N('Last'), refs[refs.length - 1]);
      parent.set(N('Count'), context.obj(isOpen ? refs.length : -refs.length)); // less than none: folded up
    };
    const root = context.obj({ Type: 'Outlines' });
    const ref = context.register(root);
    write(root, ref, this.bookmarks, true);
    this.doc.catalog.set(N('Outlines'), ref);
  }

  private addForm(source: PDFDocument, copiedFields: PDFObject[], copier: PDFObjectCopier): void {
    const sourceForm = source.catalog.lookup(N('AcroForm'));
    if (!(sourceForm instanceof PDFDict)) return;

    const widgets = new Set<PDFObject>();
    for (const page of this.doc.getPages()) {
      const annots = page.node.lookup(N('Annots'));
      if (annots instanceof PDFArray) annots.asArray().forEach((a) => widgets.add(a));
    }

    const { context } = this.doc;
    /** Keeps the parts of the field tree that are still visible on a page. */
    const prune = (ref: PDFObject, depth: number): boolean => {
      const field = context.lookup(ref);
      if (!(field instanceof PDFDict) || depth > MAX_FIELD_DEPTH) return false;
      const kids = field.lookup(N('Kids'));
      if (!(kids instanceof PDFArray)) return widgets.has(ref);
      const kept = kids.asArray().filter((kid) => prune(kid, depth + 1));
      if (kept.length === 0) return false;
      if (kept.length !== kids.size()) field.set(N('Kids'), context.obj(kept));
      return true;
    };

    const fields = copiedFields.filter((ref) => prune(ref, 0));
    if (fields.length === 0) return;

    let form = this.doc.catalog.lookup(N('AcroForm'));
    if (!(form instanceof PDFDict)) {
      form = context.obj({ Fields: [] });
      this.doc.catalog.set(N('AcroForm'), context.register(form));
    }
    const target = form as PDFDict;

    for (const ref of fields) {
      const field = context.lookup(ref, PDFDict);
      // Fields with the same name share one value, so equally named fields of different files must be told apart
      const original = fieldName(field);
      let name = original;
      for (let n = 2; this.usedFieldNames.has(name); n++) name = `${original}_${n}`;
      this.usedFieldNames.add(name);
      if (name !== original) field.set(N('T'), PDFHexString.fromText(name));
      // Defaults of the source form are inherited, so they have to move into its fields
      for (const key of ['DA', 'Q']) {
        const inherited = sourceForm.get(N(key));
        if (inherited && !field.has(N(key))) field.set(N(key), copier.copy(inherited));
      }
      target.lookup(N('Fields'), PDFArray).push(ref);
    }

    const resources = sourceForm.lookup(N('DR'));
    if (resources instanceof PDFDict) this.mergeResources(target, copier.copy(resources));
    const needAppearances = sourceForm.lookup(N('NeedAppearances'));
    if (needAppearances instanceof PDFBool && needAppearances.asBoolean()) target.set(N('NeedAppearances'), PDFBool.True);
  }

  private mergeResources(form: PDFDict, added: PDFDict): void {
    const existing = form.lookup(N('DR'));
    if (!(existing instanceof PDFDict)) {
      form.set(N('DR'), added);
      return;
    }
    for (const [kind, value] of added.entries()) {
      const group = this.doc.context.lookup(value);
      const known = existing.lookup(kind);
      if (!(known instanceof PDFDict)) existing.set(kind, value);
      else if (group instanceof PDFDict) {
        for (const [key, resource] of group.entries()) if (!known.has(key)) known.set(key, resource);
      }
    }
  }
}
