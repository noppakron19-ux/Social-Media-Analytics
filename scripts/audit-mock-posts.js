'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MOCK_DATA_PATH = path.resolve(__dirname, '../src/data/mockData.ts');
const EXPECTED_CANDIDATE_COUNT = 42;
const POSTS_COLLECTION = 'posts';
const SEED_FIELDS = [
  'postId',
  'pageId',
  'message',
  'createdTime',
  'postType',
  'permalinkUrl',
  'mediaUrl',
  'categoryId',
  'likeCount',
  'commentCount',
  'shareCount',
  'analyzed',
  'analysisStatus',
  'updatedAt',
];

function skipQuotedString(source, start) {
  const quote = source[start];
  let escaped = false;

  for (let i = start + 1; i < source.length; i += 1) {
    const char = source[i];
    if (escaped) {
      escaped = false;
    } else if (char === '\\') {
      escaped = true;
    } else if (char === quote) {
      return i + 1;
    }
  }

  throw new Error('Unterminated string while reading mockData.ts.');
}

function extractArrayObjects(source, declaration) {
  const declarationIndex = source.indexOf(declaration);
  if (declarationIndex < 0) {
    throw new Error(`Could not find ${declaration} in mockData.ts.`);
  }

  const assignmentIndex = source.indexOf('=', declarationIndex);
  const arrayStart = assignmentIndex < 0 ? -1 : source.indexOf('[', assignmentIndex + 1);
  if (arrayStart < 0) {
    throw new Error(`Could not find the array for ${declaration}.`);
  }

  let arrayDepth = 1;
  let arrayEnd = -1;
  for (let i = arrayStart + 1; i < source.length; i += 1) {
    if (source[i] === "'" || source[i] === '"' || source[i] === '`') {
      i = skipQuotedString(source, i) - 1;
      continue;
    }
    if (source[i] === '/' && source[i + 1] === '/') {
      const newline = source.indexOf('\n', i + 2);
      i = newline < 0 ? source.length : newline;
      continue;
    }
    if (source[i] === '/' && source[i + 1] === '*') {
      const commentEnd = source.indexOf('*/', i + 2);
      if (commentEnd < 0) throw new Error('Unterminated comment in mockData.ts.');
      i = commentEnd + 1;
      continue;
    }
    if (source[i] === '[') arrayDepth += 1;
    if (source[i] === ']') {
      arrayDepth -= 1;
      if (arrayDepth === 0) {
        arrayEnd = i;
        break;
      }
    }
  }

  if (arrayEnd < 0) throw new Error(`Could not close the array for ${declaration}.`);

  const body = source.slice(arrayStart + 1, arrayEnd);
  const objects = [];
  let objectDepth = 0;
  let objectStart = -1;

  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === "'" || body[i] === '"' || body[i] === '`') {
      i = skipQuotedString(body, i) - 1;
      continue;
    }
    if (body[i] === '/' && body[i + 1] === '/') {
      const newline = body.indexOf('\n', i + 2);
      i = newline < 0 ? body.length : newline;
      continue;
    }
    if (body[i] === '/' && body[i + 1] === '*') {
      const commentEnd = body.indexOf('*/', i + 2);
      if (commentEnd < 0) throw new Error('Unterminated comment in mockData.ts.');
      i = commentEnd + 1;
      continue;
    }
    if (body[i] === '{') {
      if (objectDepth === 0) objectStart = i;
      objectDepth += 1;
    } else if (body[i] === '}') {
      objectDepth -= 1;
      if (objectDepth < 0) throw new Error(`Unexpected closing brace in ${declaration}.`);
      if (objectDepth === 0 && objectStart >= 0) {
        objects.push(body.slice(objectStart, i + 1));
        objectStart = -1;
      }
    }
  }

  if (objectDepth !== 0) throw new Error(`Unclosed object in ${declaration}.`);
  return objects;
}

function decodeString(value) {
  return value.replace(/\\(['"\\])/g, '$1').replace(/\\n/g, '\n').replace(/\\r/g, '\r');
}

function readStringField(objectSource, fieldName) {
  const field = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = objectSource.match(
    new RegExp(`\\b${field}\\s*:\\s*'((?:\\\\.|[^'\\\\])*)'`)
  );
  return match ? decodeString(match[1]) : undefined;
}

function readNumberField(objectSource, fieldName) {
  const field = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = objectSource.match(new RegExp(`\\b${field}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`));
  return match ? Number(match[1]) : undefined;
}

function readSetMembers(source, setName) {
  const escapedName = setName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(
    new RegExp(`const\\s+${escapedName}\\s*=\\s*new Set\\(\\[([\\s\\S]*?)\\]\\)`)
  );
  if (!match) throw new Error(`Could not find ${setName} in mockData.ts.`);
  return new Set(Array.from(match[1].matchAll(/'((?:\\.|[^'\\])*)'/g), (item) => decodeString(item[1])));
}

function loadMockCandidates() {
  const source = fs.readFileSync(MOCK_DATA_PATH, 'utf8');
  const categoryObjects = extractArrayObjects(source, 'export const INITIAL_CATEGORIES');
  const categoryIdByName = new Map();
  for (const category of categoryObjects) {
    const categoryName = readStringField(category, 'categoryName');
    const categoryId = readStringField(category, 'categoryId');
    if (categoryName && categoryId) categoryIdByName.set(categoryName, categoryId);
  }

  const imageAssets = new Map();
  for (const match of source.matchAll(/export const (IMG_[A-Z0-9_]+)\s*=\s*'([^']+)'/g)) {
    imageAssets.set(match[1], match[2]);
  }

  const pendingIds = readSetMembers(source, 'PENDING_MOCK_IDS');
  const failedIds = readSetMembers(source, 'FAILED_MOCK_IDS');
  const rawPosts = extractArrayObjects(source, 'const RAW_INITIAL_POSTS');
  const candidates = rawPosts.map((rawPost) => {
    const uiId = readStringField(rawPost, 'id');
    const postId = readStringField(rawPost, 'postId');
    const pageId = readStringField(rawPost, 'pageId');
    const categoryName = readStringField(rawPost, 'category');
    const createdTime = readStringField(rawPost, 'createdTime');
    const imageToken = rawPost.match(/\bimageUrl\s*:\s*(IMG_[A-Z0-9_]+)/)?.[1];

    const requiredStrings = {
      uiId,
      postId,
      pageId,
      message: readStringField(rawPost, 'message'),
      createdTime,
      postType: readStringField(rawPost, 'postType'),
      permalinkUrl: readStringField(rawPost, 'permalinkUrl'),
      categoryName,
    };
    for (const [field, value] of Object.entries(requiredStrings)) {
      if (value === undefined) throw new Error(`Missing ${field} in a RAW_INITIAL_POSTS entry.`);
    }

    const categoryId = categoryIdByName.get(categoryName);
    if (!categoryId) throw new Error(`No categoryId found for category ${categoryName}.`);
    if (imageToken && !imageAssets.has(imageToken)) {
      throw new Error(`Could not resolve image asset ${imageToken}.`);
    }

    let analyzed = true;
    let analysisStatus = 'completed';
    if (pendingIds.has(uiId)) {
      analyzed = false;
      analysisStatus = 'pending';
    } else if (failedIds.has(uiId)) {
      analyzed = false;
      analysisStatus = 'failed';
    }

    const expectedSeedDoc = {
      postId,
      pageId,
      message: requiredStrings.message,
      createdTime,
      postType: requiredStrings.postType,
      permalinkUrl: requiredStrings.permalinkUrl,
      mediaUrl: imageToken ? imageAssets.get(imageToken) : null,
      categoryId,
      likeCount: readNumberField(rawPost, 'likeCount'),
      commentCount: readNumberField(rawPost, 'commentCount'),
      shareCount: readNumberField(rawPost, 'shareCount'),
      analyzed,
      analysisStatus,
      updatedAt: createdTime,
    };

    for (const field of ['likeCount', 'commentCount', 'shareCount']) {
      if (expectedSeedDoc[field] === undefined) {
        throw new Error(`Missing ${field} in RAW_INITIAL_POSTS entry ${uiId}.`);
      }
    }

    return { uiId, postId, pageId, expectedSeedDoc };
  });

  if (candidates.length !== EXPECTED_CANDIDATE_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_CANDIDATE_COUNT} mock candidates, found ${candidates.length}. Review the source before auditing.`
    );
  }

  const ids = candidates.map((candidate) => candidate.postId);
  if (new Set(ids).size !== ids.length) {
    throw new Error('Duplicate postId found in INITIAL_POSTS; refusing to produce an audit list.');
  }
  if (candidates.some(({ postId }) => !/^\d+_\d+$/.test(postId))) {
    throw new Error('Unexpected postId format in INITIAL_POSTS; refusing to produce an audit list.');
  }

  return candidates;
}

function compareSeedFields(expectedSeedDoc, actualDoc) {
  const mismatchedFields = SEED_FIELDS.filter(
    (field) => actualDoc[field] !== expectedSeedDoc[field]
  );
  const unexpectedFields = Object.keys(actualDoc).filter(
    (field) => !SEED_FIELDS.includes(field)
  );
  return { mismatchedFields, unexpectedFields };
}

function classifySnapshot(snapshot, candidate) {
  if (!snapshot.exists) {
    return {
      postId: candidate.postId,
      documentPath: `${POSTS_COLLECTION}/${candidate.postId}`,
      classification: 'NOT_FOUND',
      mismatchedFields: [],
      unexpectedFields: [],
      note: 'Candidate document does not exist.',
    };
  }

  const { mismatchedFields, unexpectedFields } = compareSeedFields(
    candidate.expectedSeedDoc,
    snapshot.data()
  );
  const matchesSeedFields = mismatchedFields.length === 0 && unexpectedFields.length === 0;

  return {
    postId: candidate.postId,
    documentPath: `${POSTS_COLLECTION}/${candidate.postId}`,
    classification: matchesSeedFields ? 'FOUND' : 'NEEDS_REVIEW',
    mismatchedFields,
    unexpectedFields,
    note: matchesSeedFields
      ? 'Seed-mapped fields match. This is a candidate match, not proof of Mock origin.'
      : 'Document exists but differs from the current Seed mapping; review before drawing conclusions.',
  };
}

// Prepared for a separately authorized read-only audit. The dry-run CLI never calls this.
async function inspectCandidateDocuments(candidates) {
  require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
  const { getAdminFirestore } = require('./firebase-admin');
  const db = getAdminFirestore();
  const refs = candidates.map((candidate) =>
    db.collection(POSTS_COLLECTION).doc(candidate.postId)
  );
  const snapshots = await db.getAll(...refs);
  return snapshots.map((snapshot, index) => classifySnapshot(snapshot, candidates[index]));
}

function csvCell(value) {
  const text = Array.isArray(value) ? value.join(';') : String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(rows) {
  const columns = ['postId', 'documentPath', 'classification', 'mismatchedFields', 'unexpectedFields'];
  return [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(',')),
  ].join('\n');
}

function parseArgs(args) {
  let dryRun = false;
  let format = 'json';
  for (const arg of args) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--format=')) {
      format = arg.slice('--format='.length);
    } else {
      throw new Error(`Unsupported option: ${arg}. This version supports --dry-run only.`);
    }
  }
  if (!dryRun) throw new Error('This version supports --dry-run only. No Firestore mode is available.');
  if (!['json', 'csv', 'both'].includes(format)) {
    throw new Error('--format must be json, csv, or both.');
  }
  return { format };
}

function runDryRun(candidates, format) {
  const candidateRows = candidates.map(({ postId }) => ({
    postId,
    documentPath: `${POSTS_COLLECTION}/${postId}`,
    classification: 'DRY_RUN_NOT_CHECKED',
    mismatchedFields: [],
    unexpectedFields: [],
  }));
  const report = {
    mode: 'dry-run',
    firestoreConnected: false,
    expectedDocumentsToCheck: candidates.length,
    candidates: candidateRows.map(({ postId, documentPath }) => ({ postId, documentPath })),
  };

  if (format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (format === 'csv') {
    process.stdout.write(`${toCsv(candidateRows)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n\n${toCsv(candidateRows)}\n`);
  }
}

try {
  const { format } = parseArgs(process.argv.slice(2));
  const candidates = loadMockCandidates();
  runDryRun(candidates, format);
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : 'Mock Posts dry-run failed.'}\n`
  );
  process.exitCode = 1;
}
