/**
 * Course > Chapter > Section tree (SRS 3.2) with CRUD, inline rename and
 * drag-and-drop moves. In "check" mode it shows checkboxes for selecting
 * sections (package building).
 */
import React, { useEffect, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Code2, FileArchive, FileText, Folder, Image as ImageIcon, Pencil, Plus, Trash2 , LucideIcon } from 'lucide-react';
import { CourseNode, MaterialKind } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp } from '../lib/app';

export type TreeKind = 'course' | 'chapter' | 'section' | 'material';
export interface TreeSel {
  kind: TreeKind;
  id: string;
}

interface Props {
  tree: CourseNode[];
  selected: TreeSel | null;
  onSelect: (sel: TreeSel) => void;
  onChanged: () => void;
  editable?: boolean;
  showMaterials?: boolean;
  checkable?: boolean;
  checked?: Set<string>;
  onCheck?: (sectionIds: string[], value: boolean) => void;
  sectionBadge?: (sectionId: string) => React.ReactNode;
  chapterBadge?: (chapterId: string) => React.ReactNode;
}

const MATERIAL_ICONS: Record<MaterialKind, LucideIcon> = {
  code: Code2,
  media: ImageIcon,
  attachment: FileArchive
};

type DragItem = { kind: 'chapter' | 'section'; id: string } | null;

export function CourseTree(props: Props) {
  const app = useApp();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ kind: TreeKind; id: string; value: string } | null>(null);
  const [drag, setDrag] = useState<DragItem>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  useEffect(() => {
    // Keep the selected item visible.
    if (!props.selected) return;
    const open = new Set(collapsed);
    let changed = false;
    props.tree.forEach((c) =>
      c.chapters.forEach((ch) =>
        ch.sections.forEach((s) => {
          if (s.id === props.selected!.id || s.materials.some((m) => m.id === props.selected!.id)) {
            [c.id, ch.id, s.id].forEach((id) => {
              if (open.has(id)) {
                open.delete(id);
                changed = true;
              }
            });
          }
        })
      )
    );
    if (changed) setCollapsed(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selected && props.selected.id]);

  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCollapsed(next);
  };

  const commitRename = async () => {
    if (!editing) return;
    const value = editing.value.trim();
    const target = editing;
    setEditing(null);
    if (!value) return;
    await app.run(async () => {
      if (target.kind === 'course') await api.courses.update(target.id, { title: value });
      else if (target.kind === 'chapter') await api.chapters.rename(target.id, value);
      else if (target.kind === 'section') await api.sections.update(target.id, { title: value });
      else await api.materials.update(target.id, { title: value });
    });
    props.onChanged();
  };

  const addChapter = async (courseId: string) => {
    const title = await app.prompt({ title: 'New chapter', label: 'Chapter title', placeholder: 'Chapter 1: Introduction' });
    if (!title) return;
    const ch = await app.run(() => api.chapters.create(courseId, title));
    if (ch) {
      props.onChanged();
      props.onSelect({ kind: 'chapter', id: ch.id });
    }
  };

  const addSection = async (chapterId: string) => {
    const title = await app.prompt({ title: 'New section', label: 'Section title', placeholder: 'Section 1.1 Overview' });
    if (!title) return;
    const s = await app.run(() => api.sections.create(chapterId, title));
    if (s) {
      props.onChanged();
      props.onSelect({ kind: 'section', id: s.id });
    }
  };

  const remove = async (kind: TreeKind, id: string, title: string) => {
    const what = kind === 'course' ? 'course and everything in it' : kind === 'chapter' ? 'chapter with all its sections' : kind === 'section' ? 'section with its materials and questions' : 'material';
    if (!(await app.confirm({ title: 'Delete ' + kind, message: 'Delete "' + title + '"?\nThis removes the ' + what + '.', confirmText: 'Delete', danger: true }))) return;
    await app.run(async () => {
      if (kind === 'course') await api.courses.remove(id);
      else if (kind === 'chapter') await api.chapters.remove(id);
      else if (kind === 'section') await api.sections.remove(id);
      else await api.materials.remove(id);
    }, 'Deleted');
    props.onChanged();
  };

  const onDrop = async (targetKind: 'course' | 'chapter' | 'section', targetId: string, parentId: string, index: number) => {
    const item = drag;
    setDrag(null);
    setDropTarget(null);
    if (!item || item.id === targetId) return;
    await app.run(async () => {
      if (item.kind === 'chapter') {
        if (targetKind === 'course') await api.chapters.move(item.id, targetId, 9999);
        else if (targetKind === 'chapter') await api.chapters.move(item.id, parentId, index);
      } else {
        if (targetKind === 'chapter') await api.sections.move(item.id, targetId, 9999);
        else if (targetKind === 'section') await api.sections.move(item.id, parentId, index);
      }
    });
    props.onChanged();
  };

  const dnd = (kind: 'course' | 'chapter' | 'section', id: string, parentId: string, index: number) =>
    props.editable
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!drag) return;
            const ok =
              (drag.kind === 'chapter' && (kind === 'course' || kind === 'chapter')) || (drag.kind === 'section' && (kind === 'chapter' || kind === 'section'));
            if (ok) {
              e.preventDefault();
              setDropTarget(id);
            }
          },
          onDragLeave: () => setDropTarget((t) => (t === id ? null : t)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            onDrop(kind, id, parentId, index);
          }
        }
      : {};

  const label = (kind: TreeKind, id: string, title: string) =>
    editing && editing.id === id ? (
      <input
        className="tree-input"
        autoFocus
        value={editing.value}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setEditing({ kind, id, value: e.target.value })}
        onBlur={commitRename}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commitRename();
          if (e.key === 'Escape') setEditing(null);
        }}
      />
    ) : (
      <span className="label" title={title}>
        {title}
      </span>
    );

  const actions = (kind: TreeKind, id: string, title: string, add?: () => void, addLabel?: string) =>
    props.editable && (
      <span className="row-actions" onClick={(e) => e.stopPropagation()}>
        {add && (
          <button className="icon-btn" title={addLabel} onClick={add}>
            <Plus size={14} />
          </button>
        )}
        <button className="icon-btn" title="Rename" onClick={() => setEditing({ kind, id, value: title })}>
          <Pencil size={14} />
        </button>
        <button className="icon-btn danger" title="Delete" onClick={() => remove(kind, id, title)}>
          <Trash2 size={14} />
        </button>
      </span>
    );

  const isSel = (id: string) => !!props.selected && props.selected.id === id;
  const checkedSet = props.checked || new Set<string>();

  return (
    <div className="tree">
      {props.tree.map((course) => {
        const courseSections = course.chapters.reduce((acc, ch) => acc.concat(ch.sections.map((s) => s.id)), [] as string[]);
        return (
          <div key={course.id}>
            <div
              className={'tree-row' + (isSel(course.id) ? ' selected' : '') + (dropTarget === course.id ? ' drop-target' : '')}
              onClick={() => props.onSelect({ kind: 'course', id: course.id })}
              onDoubleClick={() => props.editable && setEditing({ kind: 'course', id: course.id, value: course.title })}
              {...dnd('course', course.id, '', 0)}
            >
              <span className="twisty" onClick={(e) => (e.stopPropagation(), toggle(course.id))}>
                {collapsed.has(course.id) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
              </span>
              {props.checkable && (
                <input
                  type="checkbox"
                  className="tree-check"
                  checked={courseSections.length > 0 && courseSections.every((id) => checkedSet.has(id))}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => props.onCheck && props.onCheck(courseSections, e.target.checked)}
                />
              )}
              <BookOpen size={17} className="course-icon" />
              {label('course', course.id, course.title)}
              {actions('course', course.id, course.title, () => addChapter(course.id), 'Add chapter')}
            </div>
            {!collapsed.has(course.id) &&
              course.chapters.map((ch, ci) => {
                const ids = ch.sections.map((s) => s.id);
                return (
                  <div key={ch.id} style={{ paddingLeft: 18 }}>
                    <div
                      className={'tree-row' + (isSel(ch.id) ? ' selected' : '') + (dropTarget === ch.id ? ' drop-target' : '')}
                      draggable={props.editable}
                      onDragStart={() => setDrag({ kind: 'chapter', id: ch.id })}
                      onClick={() => props.onSelect({ kind: 'chapter', id: ch.id })}
                      onDoubleClick={() => props.editable && setEditing({ kind: 'chapter', id: ch.id, value: ch.title })}
                      {...dnd('chapter', ch.id, course.id, ci)}
                    >
                      <span className="twisty" onClick={(e) => (e.stopPropagation(), toggle(ch.id))}>
                        {collapsed.has(ch.id) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                      </span>
                      {props.checkable && (
                        <input
                          type="checkbox"
                          className="tree-check"
                          checked={ids.length > 0 && ids.every((id) => checkedSet.has(id))}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => props.onCheck && props.onCheck(ids, e.target.checked)}
                        />
                      )}
                      <Folder size={17} className="folder-icon" fill="#fbbf24" />
                      {label('chapter', ch.id, ch.title)}
                      {props.chapterBadge && props.chapterBadge(ch.id)}
                      {actions('chapter', ch.id, ch.title, () => addSection(ch.id), 'Add section')}
                    </div>
                    {!collapsed.has(ch.id) &&
                      ch.sections.map((s, si) => (
                        <div key={s.id} style={{ paddingLeft: 22 }}>
                          <div
                            className={'tree-row' + (isSel(s.id) ? ' selected' : '') + (dropTarget === s.id ? ' drop-target' : '')}
                            draggable={props.editable}
                            onDragStart={() => setDrag({ kind: 'section', id: s.id })}
                            onClick={() => props.onSelect({ kind: 'section', id: s.id })}
                            onDoubleClick={() => props.editable && setEditing({ kind: 'section', id: s.id, value: s.title })}
                            {...dnd('section', s.id, ch.id, si)}
                          >
                            {props.showMaterials && s.materials.length > 0 ? (
                              <span className="twisty" onClick={(e) => (e.stopPropagation(), toggle(s.id))}>
                                {collapsed.has(s.id) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                              </span>
                            ) : (
                              <span className="twisty" />
                            )}
                            {props.checkable && (
                              <input
                                type="checkbox"
                                className="tree-check"
                                checked={checkedSet.has(s.id)}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => props.onCheck && props.onCheck([s.id], e.target.checked)}
                              />
                            )}
                            <FileText size={16} className="file-icon" />
                            {label('section', s.id, s.title)}
                            {props.sectionBadge && props.sectionBadge(s.id)}
                            {actions('section', s.id, s.title)}
                          </div>
                          {props.showMaterials &&
                            !collapsed.has(s.id) &&
                            s.materials.map((m) => {
                              const Icon = MATERIAL_ICONS[m.kind];
                              return (
                                <div
                                  key={m.id}
                                  style={{ paddingLeft: 22 }}
                                  className={'tree-row' + (isSel(m.id) ? ' selected' : '')}
                                  onClick={() => props.onSelect({ kind: 'material', id: m.id })}
                                >
                                  <Icon size={14} className="file-icon" />
                                  {label('material', m.id, m.title)}
                                  {actions('material', m.id, m.title)}
                                </div>
                              );
                            })}
                        </div>
                      ))}
                  </div>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}

/** Finds the course, chapter and section that contain an item. */
export function locate(tree: CourseNode[], id: string | null | undefined): { courseId: string | null; chapterId: string | null; sectionId: string | null } {
  if (!id) return { courseId: null, chapterId: null, sectionId: null };
  for (const c of tree) {
    if (c.id === id) return { courseId: c.id, chapterId: null, sectionId: null };
    for (const ch of c.chapters) {
      if (ch.id === id) return { courseId: c.id, chapterId: ch.id, sectionId: null };
      for (const s of ch.sections) {
        if (s.id === id || s.materials.some((m) => m.id === id)) return { courseId: c.id, chapterId: ch.id, sectionId: s.id };
      }
    }
  }
  return { courseId: null, chapterId: null, sectionId: null };
}
