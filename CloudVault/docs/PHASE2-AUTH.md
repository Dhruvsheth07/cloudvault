# Phase 2 • CloudVault authentication

This guide supersedes the hosted login and scope instructions in PHASE1.md. No AWS resources changed. Sign-in can succeed while uploads are still blocked by the old scope requirements.

## Manual AWS checklist before using uploads

1. In Mumbai, open Cognito → User pools → your pool. Verify email sign-in, self-registration, email verification by code, email delivery and account recovery. Check that the existing public SPA client under Applications → App clients has no secret, can write email, allows ALLOW_USER_SRP_AUTH and supports session refresh. Keep existing MFA and password policies. Cognito may require a recovery channel different from the user's MFA channel.
2. Coordinate **both** changes below in the same maintenance window. SDK authentication normally gives the access token the space-delimited scope value `aws.cognito.signin.user.admin` instead of `openid`. Changing only one check leaves uploads blocked. This scope represents Cognito user self-service permissions. It grants no CloudVault administrator rights or cross-user access.
   - API Gateway → your HTTP API → Authorization → POST /upload-url. Keep the JWT authorizer attached. Replace the route's required `openid` scope with `aws.cognito.signin.user.admin`. Keep issuer `https://cognito-idp.ap-south-1.amazonaws.com/<pool-id>` and audience equal to the existing SPA client ID. Preserve signature, time and audience validation (API Gateway checks client_id when aud is absent). Ensure the intended stage reflects the change.
   - Lambda → existing upload URL function → Code. In the existing authorization check, replace the required scope literal with `aws.cognito.signin.user.admin`. Read trusted API Gateway JWT claims from `event.requestContext.authorizer.jwt.claims`. Require an exact match in the whitespace-separated scope list. Reject missing claims, wrong scope, wrong issuer/client, missing sub or any token_use other than access. Preserve all existing ownership, upload validation and signing checks. Derive the user key prefix from verified sub. Never accept a caller-supplied owner or object key. Keep invocation restricted to authorized sources.
3. Keep S3 private and retain existing CORS. Never remove scope enforcement, substitute an ID token or bypass the authorizer to diagnose a 403. Check both validators and sign in afresh. Confirm a valid user can upload only into their own prefix and that unauthenticated, ID-token and wrong-scope requests are rejected. Avoid logging headers, codes or signed URLs.

## Local setup

Keep the existing .env.local. Only these public Vite settings are used.

| Setting | Console location |
| --- | --- |
| VITE_COGNITO_USER_POOL_ID | Cognito → pool → Overview → User pool ID |
| VITE_COGNITO_CLIENT_ID | Applications → App clients → public SPA client → Client ID |
| VITE_API_BASE_URL | API Gateway → HTTP API → Stages → Invoke URL including any named stage, without /upload-url |

Old domain and redirect values are ignored. No client secret or AWS keys belong in Vite. Sign out of the previous hosted version before switching if possible. The new tab storage does not import or clear previous hosted sessions. Clear old localhost site data if needed, taking care with other apps on the same origin.

```powershell
Set-Location D:\cloudvault\CloudVault
npm.cmd test
npm.cmd run build
npm.cmd run dev
```

Use http://localhost:5173/ and restart Vite after configuration changes. On a new checkout install with npm.cmd ci first. Tests mock network services. The configured dev app contacts AWS and uploads immediately on selection.

## File changes

| File | Before | After and reason |
| --- | --- | --- |
| src/auth.js | OAuth configuration, redirect helpers and default storage | Pool and client only, tab restoration and sign-out. access() still uses fetchAuthSession and returns only the access token. |
| src/App.jsx | Redirect button and callback error | Mounts AuthPanel for guests and checks restoration before showing the existing dashboard. |
| src/AuthPanel.jsx | New | React forms handle Cognito steps without navigating away. |
| src/style.css | Decorative folder | Responsive form card, inputs and keyboard focus. |
| src/upload.js | 403 mentioned openid | Only the gateway error message changed to identify both scope checks. |
| .env.example | Six values | Three active values. .env.local remains untouched and ignored. |
| src/App.test.jsx | Eight upload and session cases with redirect mocks | Fourteen cases with SDK mocks, including registration, recovery, challenges, reload and scope rejection. |
| docs/PHASE2-AUTH.md | New | Current setup and migration instructions. |

## What happens when you use the forms

- Registration calls signUp with the email as username and email attribute. Cognito sends and validates the code through confirmSignUp. Resend uses resendSignUpCode. Verified users sign in separately.
- signIn uses USER_SRP_AUTH. An unconfirmed account goes to verification. RESET_PASSWORD starts recovery. confirmSignIn handles temporary password replacement, missing required attributes, password prompts, MFA selection, SMS, email and authenticator codes, and email or authenticator setup. Treat the displayed authenticator setup key as private. Each response is checked again. Unknown challenges stop sign-in. Only a completed sign-in with an access token opens the uploader.
- Forgot password calls resetPassword. confirmResetPassword submits the recovery code and new password. Cognito owns password policy and code validation. The forms clear submitted password and code fields and show predefined errors.
- Amplify v6 normally persists tokens. CloudVault keeps access tokens in memory. For a same-tab reload, the SDK storage adapter retains the ID and refresh tokens and applicable device metadata in sessionStorage. These are sensitive and accessible to scripts on this origin. The ID token is used only for SDK session restoration. Amplify's refreshAuthTokens obtains a fresh access token before fetchAuthSession resumes normal expiry handling. Closing the tab normally ends this session. Sign-out calls signOut and clears CloudVault storage. Recheck the storage integration when upgrading Amplify.
- POST /upload-url still uses a Bearer access token and retries one 401 with forced refresh. The browser PUT goes directly to S3 with Content-Type and If-None-Match only as application headers. TXT, PDF, PNG and JPEG remain limited to 1 byte through 5 MiB. Only S3 2xx means success. A retry requests a fresh URL.

## Verification

Local npm test passed 14 of 14 mocked tests. npm run build passed. No live Cognito, API Gateway, Lambda or S3 integration was exercised.

References include [Amplify sign-in steps](https://docs.amplify.aws/react/build-a-backend/auth/connect-your-frontend/sign-in/), [Cognito access token scopes](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html) and [HTTP API JWT validation](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html).
