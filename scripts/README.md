# Facebook Page Sync Utility

This is a local Node.js utility, separate from the React frontend. It reads a Facebook Page's published posts and upserts them into Firestore's existing `posts/{postId}` collection. It does not change the UI, mock data, Firestore Rules, or deploy a server.

## Requirements

- Node.js 20 or newer (uses the built-in `fetch`).
- A Meta Page Access Token that can read the selected Page's published posts and requested engagement summaries.
- A Google Cloud service account JSON with Firestore access to the target Firebase project.

## Install the script dependencies

From the repository root:

```sh
cd scripts
npm install
```

The script has its own `scripts/package.json` and lockfile; these dependencies are separate from the React app.

## Configure secrets

1. Copy `scripts/.env.example` to `scripts/.env`.
2. Set `META_PAGE_ACCESS_TOKEN` to the Page Access Token from your Meta authorization flow. Never put it in a `VITE_*` variable or the React app.
3. Set `FIREBASE_PROJECT_ID=social-media-analyze` and `FIREBASE_DATABASE_ID=ai-studio-socialmediaanaly-6c9cc455-c8ae-4f90-9f7a-ddfa63c5f966`. Set `GOOGLE_APPLICATION_CREDENTIALS` to the absolute path of a service account JSON created for that same Firebase project. Keep the JSON outside this repository. The script validates the configured project, database ID, and service account before making Meta requests or Firestore writes.

The root `.gitignore` excludes `scripts/.env` and service-account JSON file patterns. Do not commit either credential.

## Run

From the repository root:

```sh
npm run sync:facebook
```

Before calling Meta, the script verifies that the configured Firestore database is reachable with a read-only metadata request. It then calls Meta's `/{page-id}/published_posts` edge, follows `paging.next`, deduplicates the fetched rows by Facebook Post ID, and writes batches of up to 450 documents to `posts/{postId}`. Firestore errors identify the operation, collection, batch, and affected document IDs without logging credentials. It reports fetched unique, inserted, and updated counts. Re-running the script updates the same document IDs instead of creating duplicates.

The stored document follows the existing `FirestorePostDoc` model. Meta summary counts are requested for shares, likes, and comments; a count missing from the response is stored as `null` so it is not mistaken for a real zero. The script stores the first image URL returned by `full_picture` or an attachment and does not download media. Posts start with `categoryId: null`, `analyzed: false`, and `analysisStatus: pending` until a real category analysis is stored.

## Security and limitations

- Firebase Admin SDK bypasses Firestore Security Rules. This local utility is privileged; only run it from a trusted machine with a service account scoped to the intended project.
- No Rules are relaxed. This script does not make unauthenticated frontend reads possible.
- The service account file and Meta token are never printed by the script. The credentials file must stay outside the repository.
- Meta token expiry/revocation (Graph API error 190) and permission failures produce actionable errors without printing the token.
- Sync writes the `posts` collection only. It does not update `facebook_pages`, `daily_stats`, `monthly_stats`, or `sync_logs`. The React app reads those collections separately and shows empty/error states when Firestore has no accessible records; it does not substitute Mock Data.
- Meta may limit the available history and fields based on Page permissions, app mode/review, and API behavior. Successful prior Graph API testing does not by itself validate this local script's credentials or Firestore writes.
