# CloudVault phase 1

This local React app signs you in and uploads one file at a time. The dashboard shows only the current attempt. Refreshing clears that display. There is no file index.

## Configure the browser app

Select Asia Pacific (Mumbai), ap-south-1, in AWS. Open Cognito → User pools → your pool. Enter these public values in the existing `.env.local`. Vite puts VITE_ values in browser code. Never enter AWS keys, tokens or a client secret.

| Variable | Where to find the value |
| --- | --- |
| VITE_COGNITO_USER_POOL_ID | Pool → Overview → User pool ID. Copy the value starting with ap-south-1_ |
| VITE_COGNITO_CLIENT_ID | Applications → App clients → your public SPA client → Client ID |
| VITE_COGNITO_DOMAIN | Branding → Domain → Cognito domain or configured custom domain. Copy just the hostname, without https:// or a path |
| VITE_API_BASE_URL | API Gateway → APIs → your HTTP API → Stages → active stage → Invoke URL. Include a named stage if present. Omit /upload-url and any trailing slash |
| VITE_REDIRECT_SIGN_IN | Cognito → pool → Applications → App clients → SPA client → Login pages → Allowed callback URLs. Match http://localhost:5173/ |
| VITE_REDIRECT_SIGN_OUT | Same Login pages section → Allowed sign-out URLs. Verify http://localhost:5173/ including the final slash |

## Run locally

Use Node.js with npm (tested with Node 26.15.1 and npm 11.21.3). Dependencies are already installed here. For a fresh checkout run `npm.cmd ci` in the project and copy `.env.example` to `.env.local` only if missing.

```powershell
Set-Location D:\cloudvault\CloudVault
npm.cmd test
npm.cmd run build
npm.cmd run dev
```

Open http://localhost:5173/ and restart Vite after editing environment values. Free port 5173 if occupied. Without configuration the sign-in button shows setup guidance. Once configured, sign-in uses real Cognito and choosing or dropping a valid file immediately starts a real upload.

## How it works

1. `index.html` and `src/main.jsx` mount React. `vite.config.js` enables React and Tailwind and fixes the dev port. `src/style.css` adds the folder illustration and page styles. `src/App.jsx` switches between loading, sign-in and the private uploader.
2. `src/auth.js` configures Amplify Auth. Cognito manages users and hosts the login form. Amplify generates a random verifier and sends its PKCE challenge with the authorization request for openid and email. On return it checks state and exchanges the short-lived code with the verifier. This binds the exchange to the browser that started it. Amplify manages session storage and refreshes expired tokens when a valid refresh token remains. Sign-out clears the session and uses the managed logout redirect.
3. `src/upload.js` accepts text/plain, application/pdf, image/png and image/jpeg from 1 through 5,242,880 bytes. Browser checks give quick feedback. Lambda must independently validate the request and constrain the upload because clients can supply false metadata.
4. The browser sends API Gateway a POST to `/upload-url` with `{contentType: file.type, size: file.size}` and the access token as a Bearer credential. The ID token never authorizes this request. API Gateway checks the JWT signature against the issuer's public keys, issuer, audience (or client_id when aud is absent), time claims and route scope. The openid requirement helps distinguish access tokens from ID tokens. The private screen alone cannot enforce security.
5. The authorized request reaches Node.js Lambda. It should choose a user-specific key from verified identity and return fileId, key, uploadUrl and headers. The signed URL temporarily permits a specific PUT to private S3 bucket `cloudvault-media-v1`. The file bytes go directly from the browser to S3. XMLHttpRequest reports progress and sends only the returned Content-Type and If-None-Match (*) application headers. The latter prevents replacing an existing object. The browser handles Content-Length.
6. Only S3 HTTP 2xx completes the upload. Retry starts a new POST. The app never saves signed URLs. A gateway 401 triggers one forced session refresh before returning to sign-in if still unauthorized. Check scope for gateway 403. S3 403 may indicate an expired link or signature mismatch. Browser network errors can also indicate CORS failures.

## Console checklist

- Confirm the public client has no secret, managed login has a domain and identity provider, authorization code grant is enabled, and openid and email are allowed. Check both URLs above separately.
- API Gateway → Authorization and Routes. Verify POST /upload-url uses the JWT authorizer with issuer `https://cognito-idp.ap-south-1.amazonaws.com/<pool-id>`, client ID audience and openid scope. Check its Lambda integration.
- HTTP API → CORS. Check origin `http://localhost:5173` without trailing slash, POST and headers Authorization and Content-Type. OPTIONS preflight must work without a token.
- S3 → Buckets → cloudvault-media-v1 → Permissions. Verify public access stays blocked and CORS allows that same origin, PUT, Content-Type and If-None-Match. CORS controls browser access. The signature grants write permission.

## Verification

`src/App.test.jsx` uses Vitest and jsdom with mocked Amplify, fetch and XMLHttpRequest. All 8 tests passed, covering invalid type, empty and oversized files, inclusive limits, guest access, repeated 401, successful PUT with header separation, expired link retry and network failure. The Vite production build passed. No live AWS configuration, login or upload was tested.

See [Amplify session management](https://docs.amplify.aws/react/build-a-backend/auth/connect-your-frontend/manage-user-sessions/) and [API Gateway JWT validation](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html).
