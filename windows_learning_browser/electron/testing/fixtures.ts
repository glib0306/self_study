/**
 * Test fixtures: writes real .pau v1 packages and SLSP1 license tokens with
 * the same primitives and formats as the Problem Editor (shared/pau.ts,
 * shared/license.ts), so the self-test and unit tests exercise the genuine
 * verification and decryption paths. Used only by tests.
 */
import { generateKeyPairSync, KeyObject } from 'crypto';
import * as zlib from 'zlib';
import { Assessment, Asset, Question, RichDoc } from '../../shared/domain';
import { aadFor, PAU_ENTRIES, PauCourseDocument, PauEntryInfo, PauHeader } from '../../shared/pau';
import { StatusFile, StatusFileBody, StatusFileEntry, STATUS_FILE_FORMAT, STATUS_FILE_VERSION } from '../../shared/syncfile';
import { CATALOG_FORMAT, CATALOG_FORMAT_VERSION, CatalogBody, CatalogFile, makeCatalogFile } from '../../shared/catalog';
import { base64url, newId } from '../util/common';
import { encryptBuffer, issueDelegatedLicenseToken, issueIssuerCertificate, issueLicenseToken, LicenseTokenInput, newContentKey, sha256Hex, sign, writeContainer } from '../services/pauCrypto';

export interface Publisher {
  privateKey: KeyObject;
  publicDer: Buffer;
  fingerprint: string;
  pem: string;
}

export function makePublisher(): Publisher {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  return { privateKey, publicDer, fingerprint: sha256Hex(publicDer), pem: publicKey.export({ format: 'pem', type: 'spki' }) as string };
}

export interface BuiltPackage {
  file: string;
  header: PauHeader;
  headerBytes: Buffer;
  cek: Buffer;
}

export async function writePackage(file: string, doc: PauCourseDocument, version: number, publisher: Publisher, assetData: Record<string, Buffer>): Promise<BuiltPackage> {
  const cek = newContentKey();
  const courseId = doc.course.id;
  const entries: PauEntryInfo[] = [];
  const data: Array<{ path: string; data: Buffer }> = [];
  const json = Buffer.from(JSON.stringify(doc), 'utf8');
  const course = encryptBuffer(zlib.deflateRawSync(json), cek, aadFor(courseId, version, PAU_ENTRIES.course));
  entries.push({ path: PAU_ENTRIES.course, kind: 'course', assetId: null, plainSize: json.length, compression: 'deflate', sha256: sha256Hex(course) });
  data.push({ path: PAU_ENTRIES.course, data: course });
  Object.keys(assetData).forEach((id) => {
    const p = PAU_ENTRIES.assetPrefix + id + '.bin';
    const enc = encryptBuffer(assetData[id], cek, aadFor(courseId, version, p));
    entries.push({ path: p, kind: 'asset', assetId: id, plainSize: assetData[id].length, compression: 'none', sha256: sha256Hex(enc) });
    data.push({ path: p, data: enc });
  });
  const header: PauHeader = {
    format: 'pau',
    formatVersion: 1,
    packageId: newId(),
    createdAt: new Date().toISOString(),
    generator: 'Problem Editor (test fixture)',
    course: { id: courseId, title: doc.course.title, version },
    encryption: { algorithm: 'AES-256-GCM', keyId: newId() },
    publisher: { algorithm: 'ECDSA-P256-SHA256', keyFingerprint: publisher.fingerprint, publicKey: publisher.publicDer.toString('base64') },
    entries
  };
  const headerBytes = Buffer.from(JSON.stringify(header, null, 2), 'utf8');
  await writeContainer(file, [{ path: PAU_ENTRIES.header, data: headerBytes }, { path: PAU_ENTRIES.signature, data: sign(headerBytes, publisher.privateKey) }].concat(data));
  return { file, header, headerBytes, cek };
}

/**
 * License fixture options. Licenses are QR-only (payload version 2) by default,
 * like the generators issue them; qrOnly: false issues an older version 1
 * license that needs its license number.
 */
export interface LicenseOpts {
  number: string;
  bindId: string | null;
  machineBound: boolean;
  validUntil?: string | null;
  licenseId?: string;
  qrOnly?: boolean;
  /** Device encryption key of the bound installation: issues a version 3 license (as the generators do). */
  deviceKey?: Buffer | null;
}

function tokenInput(pkg: BuiltPackage, opts: LicenseOpts): LicenseTokenInput {
  return {
    licenseId: opts.licenseId || newId(),
    licenseNumber: opts.number,
    courseId: pkg.header.course.id,
    packageId: pkg.header.packageId,
    keyId: pkg.header.encryption.keyId,
    machineBound: opts.machineBound,
    bindId: opts.bindId,
    validUntil: opts.validUntil || null,
    issuedAt: new Date().toISOString(),
    qrOnly: opts.qrOnly !== false,
    deviceKey: opts.deviceKey || null
  };
}

export function makeLicense(
  pkg: BuiltPackage,
  publisher: Publisher,
  opts: LicenseOpts
): { token: string; number: string; licenseId: string } {
  const input = tokenInput(pkg, opts);
  return { token: issueLicenseToken(input, pkg.cek, publisher.privateKey), number: opts.number, licenseId: input.licenseId };
}

export interface Issuer {
  privateKey: KeyObject;
  publicDer: Buffer;
  certificate: string;
}

/** A QR License Number Generator key certified by the publisher (shared/license.ts SLSPC1). */
export function makeIssuer(publisher: Publisher, opts: { validFrom?: string; validUntil?: string | null; courses?: string[] | null; name?: string } = {}): Issuer {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const certificate = issueIssuerCertificate(
    {
      v: 1,
      id: newId(),
      iss: publisher.fingerprint,
      key: publicDer.toString('base64'),
      name: opts.name || 'Test generator',
      nb: opts.validFrom || new Date(Date.now() - 60000).toISOString(),
      na: opts.validUntil === undefined ? new Date(Date.now() + 365 * 86400000).toISOString() : opts.validUntil,
      c: opts.courses || null
    },
    publisher.privateKey
  );
  return { privateKey, publicDer, certificate };
}

/** A QR License Number Generator that signs its own certificate (no link with the Problem Editor). */
export function makeSelfIssuer(name = 'QR License Number Generator'): Issuer & { fingerprint: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const fingerprint = sha256Hex(publicDer);
  const certificate = issueIssuerCertificate(
    { v: 1, id: newId(), iss: fingerprint, key: publicDer.toString('base64'), name, nb: new Date(Date.now() - 60000).toISOString(), na: null, c: null },
    privateKey
  );
  return { privateKey, publicDer, certificate, fingerprint };
}

/** A course list (.pcs) as the generator's Courses page exports it (shared/catalog.ts). */
export function makeCatalog(issuer: Issuer & { fingerprint: string }, pkgs: Array<{ pkg: BuiltPackage; fileName: string; price: number | null; code: string }>, name = 'QR License Number Generator'): CatalogFile {
  const body = {
    format: CATALOG_FORMAT,
    formatVersion: CATALOG_FORMAT_VERSION,
    issuerName: name,
    issuerKey: issuer.publicDer.toString('base64'),
    issuerFingerprint: issuer.fingerprint,
    createdAt: new Date().toISOString(),
    courses: pkgs.map((x) => ({
      packageId: x.pkg.header.packageId,
      courseId: x.pkg.header.course.id,
      title: x.pkg.header.course.title,
      code: x.code,
      version: x.pkg.header.course.version,
      versionLabel: '1.0.0',
      fileName: x.fileName,
      size: 0,
      headerSha256: sha256Hex(x.pkg.headerBytes),
      publisherFingerprint: x.pkg.header.publisher.keyFingerprint,
      price: x.price,
      currency: 'USD'
    }))
  } as CatalogBody;
  return makeCatalogFile(body, (bytes) => sign(bytes, issuer.privateKey));
}

/** An SLSP2 license issued by a generator. */
export function makeDelegatedLicense(
  pkg: BuiltPackage,
  issuer: Issuer,
  opts: LicenseOpts
): { token: string; number: string; licenseId: string } {
  const input = tokenInput(pkg, opts);
  return { token: issueDelegatedLicenseToken(input, pkg.cek, issuer.privateKey, issuer.certificate), number: opts.number, licenseId: input.licenseId };
}

/**
 * A .slspstatus file as the QR License Generator writes it (shared/syncfile.ts):
 * body = base64url(UTF-8 JSON), signature = ECDSA-P256-SHA256 (DER, base64) by
 * the issuer key over the body bytes, certificate = the issuer's SLSPC1 text.
 */
export function makeStatusFile(issuer: Issuer, licenses: StatusFileEntry[], opts: { issuedAt?: string; name?: string } = {}): StatusFile {
  const body: StatusFileBody = { issuedAt: opts.issuedAt || new Date().toISOString(), issuer: opts.name || 'Test generator', licenses };
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  return { format: STATUS_FILE_FORMAT, formatVersion: STATUS_FILE_VERSION, certificate: issuer.certificate, body: base64url(bytes), signature: sign(bytes, issuer.privateKey).toString('base64') };
}

/* ---------------- sample course ---------------- */

const now = new Date().toISOString();
const text = (t: string, marks?: Array<{ type: string }>) => ({ type: 'text', text: t, marks });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });

function sectionDoc(title: string, imageId: string | null): RichDoc {
  const content: unknown[] = [
    { type: 'heading', attrs: { level: 2 }, content: [text(title)] },
    para(text('In this section you learn how '), text(title.toLowerCase(), [{ type: 'bold' }]), text(' work in Python, with examples you can run yourself.')),
    { type: 'bulletList', content: [{ type: 'listItem', content: [para(text('Read the explanation'))] }, { type: 'listItem', content: [para(text('Study the code example'))] }, { type: 'listItem', content: [para(text('Answer the practice questions'))] }] },
    { type: 'heading', attrs: { level: 3 }, content: [text('Code Example')] },
    { type: 'codeBlock', attrs: { language: 'python' }, content: [text('def greet(name):\n    """Return a greeting."""\n    return f"Hello, {name}!"\n\nfor student in ["Ann", "Ben"]:\n    print(greet(student))')] },
    para(text('The area of a circle is '), { type: 'mathInline', attrs: { latex: 'A = \\pi r^2' } }, text(' and the quadratic formula is:')),
    { type: 'mathBlock', attrs: { latex: 'x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}' } },
    { type: 'heading', attrs: { level: 3 }, content: [text('Summary Table')] },
    {
      type: 'table',
      content: [
        { type: 'tableRow', content: ['Type', 'Example', 'Mutable'].map((h) => ({ type: 'tableHeader', content: [para(text(h))] })) },
        { type: 'tableRow', content: ['list', '[1, 2, 3]', 'Yes'].map((h) => ({ type: 'tableCell', content: [para(text(h))] })) },
        { type: 'tableRow', content: ['tuple', '(1, 2, 3)', 'No'].map((h) => ({ type: 'tableCell', content: [para(text(h))] })) },
        { type: 'tableRow', content: ['dict', "{'a': 1}", 'Yes'].map((h) => ({ type: 'tableCell', content: [para(text(h))] })) }
      ]
    }
  ];
  if (imageId) content.push({ type: 'image', attrs: { assetId: imageId, alt: 'Diagram', title: 'Figure 1. Program flow' } });
  return { type: 'doc', content } as RichDoc;
}

export interface SampleCourse {
  doc: PauCourseDocument;
  assets: Record<string, Buffer>;
  /** Correct responses (renderer format) for every question, keyed by id. */
  answers: Record<string, unknown>;
  wrong: Record<string, unknown>;
  assessmentId: string;
  questionIds: string[];
}

export function sampleCourse(courseId: string, title: string, versionLabel: string, image: Buffer, zip: Buffer): SampleCourse {
  const imageId = newId();
  const zipId = newId();
  const sectionIds: string[] = [];
  const answers: Record<string, unknown> = {};
  const wrong: Record<string, unknown> = {};
  const cats = ['cat-application', 'cat-creativity', 'cat-theory', 'cat-math'];
  const q = (sectionId: string, i: number, spec: Question['spec'], right: unknown, bad: unknown, title: string): Question => {
    const id = newId();
    answers[id] = right;
    wrong[id] = bad;
    return {
      id,
      sectionId,
      type: spec.type,
      title,
      description: '',
      content: { type: 'doc', content: [para(text(title))] } as RichDoc,
      weight: 4,
      categoryId: cats[i % 4],
      difficulty: 'medium',
      scoringMode: 'all_or_nothing',
      relatedSectionIds: [sectionId],
      tags: [],
      spec,
      position: i,
      createdAt: now,
      updatedAt: now
    };
  };
  const chapters = [
    { title: 'Getting Started', sections: ['Variables and Types', 'Input and Output'] },
    { title: 'Control Flow', sections: ['Conditions', 'Loops'] },
    { title: 'Functions and Modules', sections: ['Defining Functions', 'Using Modules'] }
  ].map((c, ci) => {
    const chapterId = newId();
    return {
      id: chapterId,
      title: c.title,
      position: ci,
      sections: c.sections.map((st, si) => {
        const id = newId();
        sectionIds.push(id);
        const questions: Question[] = [];
        const o = () => ({ id: newId(), text: '', imageAssetId: null as string | null });
        if (ci === 0 && si === 0) {
          const opts = ['int', 'str', 'list', 'float'].map((x) => Object.assign(o(), { text: x }));
          questions.push(q(id, 0, { type: 'single_choice', options: opts, correctOptionId: opts[1].id, shuffle: false }, { type: 'single_choice', optionId: opts[1].id }, { type: 'single_choice', optionId: opts[0].id }, 'What is the type of "hello"?'));
          const m = ['list', 'tuple', 'dict', 'int'].map((x) => Object.assign(o(), { text: x }));
          questions.push(q(id, 1, { type: 'multiple_choice', options: m, correctOptionIds: [m[0].id, m[2].id], shuffle: false }, { type: 'multiple_choice', optionIds: [m[0].id, m[2].id] }, { type: 'multiple_choice', optionIds: [m[1].id] }, 'Which types are mutable?'));
        }
        if (ci === 1 && si === 0) {
          questions.push(
            q(id, 2, { type: 'fill_blank', template: 'The keyword for a condition is [[1]].', blanks: [{ id: '1', acceptedAnswers: ['if'], caseSensitive: false }] }, { type: 'fill_blank', answers: { '1': 'if' } }, { type: 'fill_blank', answers: { '1': 'when' } }, 'Complete the sentence')
          );
        }
        if (ci === 1 && si === 1) {
          const pairs = [
            { id: newId(), left: 'for', right: 'iterate over items' },
            { id: newId(), left: 'while', right: 'repeat while true' },
            { id: newId(), left: 'break', right: 'leave the loop' }
          ];
          // Matching answers are resolved by the self-test from the student view (option order).
          questions.push(q(id, 3, { type: 'matching', pairs, distractors: ['define a class'] }, { type: 'matching', pairs: pairs.map((p) => [p.id, p.right]) }, { type: 'matching', matches: {} }, 'Match each keyword'));
          questions.push(
            q(
              id,
              4,
              { type: 'figure_selection', imageAssetId: imageId, regions: [{ id: 'r1', label: 'Start', x: 0.05, y: 0.1, width: 0.3, height: 0.3, correct: true }, { id: 'r2', label: 'End', x: 0.6, y: 0.55, width: 0.3, height: 0.3, correct: false }] },
              { type: 'figure_selection', regionIds: ['r1'] },
              { type: 'figure_selection', regionIds: ['r2'] },
              'Select the start of the program'
            )
          );
        }
        if (ci === 2 && si === 0) {
          questions.push(q(id, 5, { type: 'jigsaw', imageAssetId: imageId, rows: 2, cols: 2, timeLimitSeconds: 0 }, { type: 'jigsaw', placement: [0, 1, 2, 3], moved: true }, { type: 'jigsaw', placement: [1, 0, 2, 3], moved: true }, 'Complete the picture'));
        }
        return {
          id,
          title: st,
          position: si,
          doc: sectionDoc(st, ci === 0 && si === 0 ? imageId : null),
          tags: [],
          materials:
            ci === 0 && si === 0
              ? [
                  { id: newId(), sectionId: id, kind: 'code' as const, title: 'Hello program', position: 0, body: { kind: 'code' as const, language: 'javascript' as const, source: 'const names = ["Ann", "Ben"];\nnames.forEach((n) => console.log("Hello, " + n));', style: { theme: 'dark' as const, lineNumbers: true, fontSize: 14 }, runnable: true, caption: 'Runs in the app' }, createdAt: now, updatedAt: now },
                  { id: newId(), sectionId: id, kind: 'media' as const, title: 'Program flow diagram', position: 1, body: { kind: 'media' as const, assetId: imageId, caption: 'How a program runs', loop: false, autoplay: false }, createdAt: now, updatedAt: now },
                  { id: newId(), sectionId: id, kind: 'attachment' as const, title: 'Exercise files', position: 2, body: { kind: 'attachment' as const, assetId: zipId, description: 'Starter code', validation: null }, createdAt: now, updatedAt: now }
                ]
              : [],
          questions
        };
      })
    };
  });
  const all = chapters.reduce((a, c) => a.concat(c.sections.reduce((b, s) => b.concat(s.questions), [] as Question[])), [] as Question[]);
  const assessment: Assessment = {
    id: newId(),
    courseId,
    title: 'Python Basics Quiz',
    type: 'quiz',
    durationMinutes: 30,
    totalScore: 100,
    passingScore: 60,
    status: 'published',
    scoringMethod: 'weight',
    categoryWeights: [],
    questionIds: all.map((x) => x.id),
    shuffleQuestions: false,
    createdAt: now,
    updatedAt: now
  };
  const asset = (id: string, kind: Asset['kind'], fileName: string, mimeType: string, data: Buffer): Asset => ({
    id,
    folderId: null,
    kind,
    fileName,
    mimeType,
    size: data.length,
    sha256: sha256Hex(data),
    width: null,
    height: null,
    createdAt: now,
    updatedAt: now
  });
  const doc: PauCourseDocument = {
    formatVersion: 1,
    course: { id: courseId, code: 'PY-101', title, description: 'Learn Python step by step: variables, control flow, functions and modules.', author: 'Education Center', objectives: [], language: 'en', coverAssetId: null, versionLabel, publishedAt: now },
    categories: [
      { id: 'cat-application', name: 'Application Ability', description: '', builtin: true },
      { id: 'cat-creativity', name: 'Creativity', description: '', builtin: true },
      { id: 'cat-theory', name: 'Theoretical Ability', description: '', builtin: true },
      { id: 'cat-math', name: 'Mathematical Talent', description: '', builtin: true }
    ],
    chapters,
    assessments: [assessment],
    assets: [asset(imageId, 'image', 'diagram.png', 'image/png', image), asset(zipId, 'zip', 'exercises.zip', 'application/zip', zip)]
  };
  return { doc, assets: { [imageId]: image, [zipId]: zip }, answers, wrong, assessmentId: assessment.id, questionIds: all.map((x) => x.id) };
}
