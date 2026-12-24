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

/**
 * Builds one PDF out of pages of others. Unlike pdf-lib's own copyPages this keeps form fields working and lets links
 * between copied pages point at the copies.
 */
export class PdfPageCollector {
  private readonly usedFieldNames = new Set<string>();

  private constructor(readonly doc: PDFDocument) {}

  static async create(): Promise<PdfPageCollector> {
    return new PdfPageCollector(await PDFDocument.create());
  }

  addPages(source: PDFDocument, pageIndices: number[]): void {
    const copier = PDFObjectCopier.for(source.context, this.doc.context);
    // The copier follows every reference. Telling it in advance where pages end up keeps links and form widgets on the
    // new pages, and keeps pages that are left out (with all their content) from being dragged in through them.
    const mapped = (copier as unknown as { traversedObjects: Map<PDFObject, PDFObject> }).traversedObjects;
    const sourcePages = source.getPages();
    for (const page of sourcePages) mapped.set(page.ref, PDFNull);
    const targets = pageIndices.map((index) => ({ page: sourcePages[index], ref: this.doc.context.nextRef() }));
    for (const { page, ref } of targets) if (mapped.get(page.ref) === PDFNull) mapped.set(page.ref, ref);

    for (const { page, ref } of targets) {
      const leaf = copier.copy(page.node);
      this.doc.context.assign(ref, leaf);
      this.doc.addPage(PDFPage.of(leaf, ref, this.doc));
    }
    this.addForm(source, copier);
  }

  async save(): Promise<Uint8Array> {
    dropUnreachableObjects(this.doc);
    return this.doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  }

  private addForm(source: PDFDocument, copier: PDFObjectCopier): void {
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
      if (!(field instanceof PDFDict) || depth > 32) return false;
      const kids = field.lookup(N('Kids'));
      if (!(kids instanceof PDFArray)) return widgets.has(ref);
      const kept = kids.asArray().filter((kid) => prune(kid, depth + 1));
      if (kept.length === 0) return false;
      if (kept.length !== kids.size()) field.set(N('Kids'), context.obj(kept));
      return true;
    };

    const sourceFields = sourceForm.lookup(N('Fields'));
    const fields = (sourceFields instanceof PDFArray ? sourceFields.asArray() : [])
      .map((ref) => copier.copy(ref))
      .filter((ref) => prune(ref, 0));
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
