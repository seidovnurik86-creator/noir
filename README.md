# NOIR — YouTube Music Player

A mobile-first YouTube Music discovery and audio player for Android browsers. Search and suggestions use YouTube Music only. The Node server uses `@distube/ytdl-core` to request an available non-DRM audio format and stream it to the browser, including byte-range requests when the source format exposes a known length. Availability may vary by video, region, and YouTube delivery restrictions.

## Run locally

Requires Node.js >=22.22.2.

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

- YouTube Music search availability depends on the service response and may change without notice.
- YouTube audio delivery is provided by an unofficial third-party library and may break when YouTube changes its delivery systems or rate-limits the server.
- DRM-protected formats are not selected. YouTube Music search results do not guarantee that a corresponding audio format will be available.
- The updated source must be pushed to GitHub and redeployed on Render before the public site changes.

## Deploy to Render

This repo includes `render.yaml` for a Render Web Service deployment. Push the project to a GitHub repository, then in Render choose **New → Blueprint** and connect the repository. Render reads `render.yaml`, creates the Node web service, and exposes a public HTTPS URL after deployment. The service health check is `/health`.
