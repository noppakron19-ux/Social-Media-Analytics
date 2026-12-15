'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const EXPECTED_FIREBASE_PROJECT_ID = 'social-media-analyze';
const EXPECTED_FIREBASE_DATABASE_ID =
  'ai-studio-socialmediaanaly-6c9cc455-c8ae-4f90-9f7a-ddfa63c5f966';

function getAdminFirestore() {
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const databaseId = process.env.FIREBASE_DATABASE_ID?.trim();
  const credentialsSetting = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();

  if (!projectId) {
    throw new Error('Missing FIREBASE_PROJECT_ID in scripts/.env.');
  }
  if (projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new Error(
      `FIREBASE_PROJECT_ID must be "${EXPECTED_FIREBASE_PROJECT_ID}". No Firestore connection or writes were made.`
    );
  }
  if (!databaseId) {
    throw new Error('Missing FIREBASE_DATABASE_ID in scripts/.env.');
  }
  if (databaseId !== EXPECTED_FIREBASE_DATABASE_ID) {
    throw new Error(
      `FIREBASE_DATABASE_ID must be "${EXPECTED_FIREBASE_DATABASE_ID}". No Firestore connection or writes were made.`
    );
  }
  if (!credentialsSetting) {
    throw new Error('Missing GOOGLE_APPLICATION_CREDENTIALS in scripts/.env.');
  }

  const credentialsPath = path.isAbsolute(credentialsSetting)
    ? credentialsSetting
    : path.resolve(__dirname, credentialsSetting);

  if (!fs.existsSync(credentialsPath)) {
    throw new Error('Service account file was not found at GOOGLE_APPLICATION_CREDENTIALS.');
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
  } catch {
    throw new Error('Service account file is not valid JSON.');
  }

  if (serviceAccount.type !== 'service_account' || !serviceAccount.project_id) {
    throw new Error('Credentials must be a Google Cloud service account JSON file.');
  }

  if (
    serviceAccount.project_id !== EXPECTED_FIREBASE_PROJECT_ID ||
    serviceAccount.project_id !== projectId
  ) {
    throw new Error(
      `Firebase project mismatch: FIREBASE_PROJECT_ID is "${projectId}" but the service account belongs to "${serviceAccount.project_id}". No Firestore writes were made.`
    );
  }

  const app =
    getApps()[0] ??
    initializeApp({
      credential: cert(serviceAccount),
      projectId,
    });

  return getFirestore(app, databaseId);
}

module.exports = { getAdminFirestore };
