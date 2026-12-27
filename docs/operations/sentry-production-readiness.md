# Sentry production readiness

KidsTech uses separate Sentry projects for the backend and frontend. The application code is provider-independent; add the variables below to the eventual hosting provider's runtime/build environment when deployment is selected.

## Privacy controls — required before production traffic

In each Sentry project (`kidstech-backend` and `kidstech-frontend`):

1. Open **Project Settings → Security & Privacy**.
2. Enable **Prevent Storing of IP Addresses**.
3. Review the project's data scrubbing settings and remove any collection of sensitive request data.
4. Keep access to project events restricted to authorized maintainers.

The SDKs also set `dataCollection.userInfo=false` and disable automatic collection of cookies, headers, URL query parameters, request bodies, database query values, and stack-frame variables. Event-level filters remain enabled as a second layer. Do not add student names, email addresses, IDs, assessment answers, credentials, or other student records to Sentry tags, messages, contexts, or breadcrumbs.

## Backend runtime variables

Set these on the backend service:

- `SENTRY_DSN`: DSN for the `kidstech-backend` Sentry project.
- `SENTRY_ENVIRONMENT=production`.
- `SENTRY_RELEASE`: deployed Git commit SHA (recommended).

The backend SDK remains disabled if `SENTRY_DSN` is blank.

## Frontend build variables

Set these in the frontend build environment:

- `VITE_SENTRY_DSN`: DSN for the `kidstech-frontend` Sentry project.
- `VITE_SENTRY_ENVIRONMENT=production`.
- `SENTRY_ORG=emmanuelson`.
- `SENTRY_PROJECT=kidstech-frontend`.
- `SENTRY_AUTH_TOKEN`: Sentry organization auth token used only by the build plugin.

The Sentry Vite plugin is activated only for production builds when all three build-only values (`SENTRY_ORG`, `SENTRY_PROJECT`, and `SENTRY_AUTH_TOKEN`) are present. It uploads hidden source maps and removes them from the generated build output. The auth token must never use a `VITE_` prefix and must never be committed or exposed to the browser.

If the build-only credentials are absent, the frontend still builds and sends events using its DSN, but source maps are not uploaded.

## Release and environment discipline

- Use `development`, `staging`, and `production` consistently; Sentry environment names are case-sensitive.
- Use the Git commit SHA as the backend release identifier.
- The frontend build plugin creates release/debug-ID metadata and uploads matching source maps during the production build.
- Do not reuse development DSNs in production.
- Never place DSNs, auth tokens, or other secrets in source code or committed environment files. The frontend DSN is a public client identifier, but the backend DSN and build auth token should still be managed as deployment configuration.

## Production activation checklist

- [ ] Set the two production DSNs in the correct service/build environments.
- [ ] Set both Sentry environments to `production`.
- [ ] Set the backend release to the deployed commit SHA.
- [ ] Add the frontend Sentry build token as a secret and confirm source-map upload in a production build.
- [ ] Enable **Prevent Storing of IP Addresses** in both Sentry projects.
- [ ] Confirm no student data, credentials, request bodies, or query parameters appear in a test event.
- [ ] Verify one controlled backend event and one controlled frontend event after deployment.
- [ ] Confirm high-priority issue alerts notify the intended maintainers.

Do not activate production monitoring until the privacy controls and deployment variables above have been verified in the actual hosting environment.
