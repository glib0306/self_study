import { defaultMaterialBody, Material, MaterialKind } from '../../shared/domain';
import { LIMITS } from '../../shared/validation';
import { boundedJson, newId, nowIso, parseJson, requireId, requireIndex, requireObject, requireOneOf, requireText, UserError } from '../util/common';
import { audit, Ctx } from './context';
import { CourseService, nextPosition, reorder } from './courses';
import { sanitizeMaterialBody } from './sanitize';

type MaterialRow = Omit<Material, 'body'> & { body: string };
const COLUMNS = 'id, section_id AS sectionId, kind, title, position, body, created_at AS createdAt, updated_at AS updatedAt';
const KINDS: MaterialKind[] = ['code', 'media', 'attachment'];

function toMaterial(row: MaterialRow): Material {
  return Object.assign({}, row, { body: parseJson(row.body, defaultMaterialBody(row.kind)) });
}

export class MaterialService {
  constructor(private ctx: Ctx, private courses: CourseService) {}

  get(id: unknown): Material {
    const row = this.ctx.db.get<MaterialRow>('SELECT ' + COLUMNS + ' FROM materials WHERE id = :id', { id: requireId(id) });
    if (!row) throw new UserError('Material not found.');
    return toMaterial(row);
  }

  listBySection(sectionId: unknown): Material[] {
    return this.ctx.db
      .all<MaterialRow>('SELECT ' + COLUMNS + ' FROM materials WHERE section_id = :id ORDER BY position', { id: requireId(sectionId) })
      .map(toMaterial);
  }

  create(sectionId: unknown, kind: unknown, title: unknown, body?: unknown): Material {
    const section = this.courses.getSection(sectionId);
    const k = requireOneOf<MaterialKind>(kind, KINDS, 'material type');
    const id = newId();
    const now = nowIso();
    const cleanBody = body === undefined ? defaultMaterialBody(k) : sanitizeMaterialBody(k, body);
    this.ctx.db.run(
      'INSERT INTO materials (id, section_id, kind, title, position, body, created_at, updated_at) VALUES (:id, :s, :k, :t, :p, :b, :now, :now)',
      {
        id,
        s: section.id,
        k,
        t: requireText(title, 'Title', 1, LIMITS.titleMax),
        p: nextPosition(this.ctx, 'materials', 'section_id', section.id),
        b: boundedJson(cleanBody, 'Material', LIMITS.docMaxBytes),
        now
      }
    );
    this.courses.touch(this.courses.courseIdOfSection(section.id));
    audit(this.ctx, 'create', 'material', id, k);
    return this.get(id);
  }

  update(id: unknown, patch: unknown): Material {
    const m = this.get(id);
    const p = requireObject(patch, 'material');
    const title = p.title !== undefined ? requireText(p.title, 'Title', 1, LIMITS.titleMax) : m.title;
    const body = p.body !== undefined ? sanitizeMaterialBody(m.kind, p.body) : m.body;
    this.ctx.db.run('UPDATE materials SET title = :t, body = :b, updated_at = :now WHERE id = :id', {
      t: title,
      b: boundedJson(body, 'Material', LIMITS.docMaxBytes),
      now: nowIso(),
      id: m.id
    });
    this.courses.touch(this.courses.courseIdOfSection(m.sectionId));
    return this.get(m.id);
  }

  remove(id: unknown): void {
    const m = this.get(id);
    this.ctx.db.run('DELETE FROM materials WHERE id = :id', { id: m.id });
    audit(this.ctx, 'delete', 'material', m.id, m.title);
  }

  move(id: unknown, targetSectionId: unknown, index: unknown): void {
    const m = this.get(id);
    const target = this.courses.getSection(targetSectionId);
    reorder(this.ctx, 'materials', 'section_id', m.id, target.id, requireIndex(index));
  }
}
