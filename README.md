# NOIR Music Search

A mobile-first music search page for Android browsers. Search results combine Jamendo (artist-authorized downloads) and iTunes (preview-only tracks). Duplicate matching supports Unicode titles and artist names, including Cyrillic and other non-Latin scripts. MP3 downloads are only offered for Jamendo tracks where the artist has explicitly enabled downloading.

## Run locally

Requires Node.js 18+ (Node 20+ recommended). There are **no npm dependencies**.

```bash
npm start
```

Open http://localhost:3000 in a browser. Server health check: http://localhost:3000/health

## Tests

```bash
npm test
```

Tests validate MP3 detection, artwork file signatures, and ID3v2.3 tag/cover embedding. A local HTTP smoke check can be done by starting the server and requesting `/` and `/health`.

## Current limitations

- Jamendo and iTunes are remote services; search/preview availability depends on internet access and their APIs.
- iTunes results only offer short previews, not full-track downloads.
- MP3 downloads are available only for tracks with Jamendo artist-download permission.
- Download tagging embeds title, artist, album, album artist, year, genre when available, and JPEG/PNG/WebP artwork (supported image types in APIC).
- This project has not yet been deployed to a public hosting provider.

## Deploy to Render

This repo includes `render.yaml` for a Render Web Service deployment. Push the project to a GitHub repository, then in Render choose **New → Blueprint** and connect the repository. Render reads `render.yaml`, creates the Node web service, and exposes a public HTTPS URL after deployment. The service health check is `/health`.
