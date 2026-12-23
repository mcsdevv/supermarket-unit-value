# Automatic publishing to the Chrome Web Store

When a new version is released, GitHub now uploads the release zip to the
Chrome Web Store and submits it for review automatically. No password, key
file, or secret is stored in GitHub: for each run, Google gives GitHub a
short-lived token (it expires after about an hour) that only works for this
repository, only from the `main` branch.

Until the one-time setup below is finished, releases keep working as before.
The publish step shows a yellow warning and skips the store. Once setup is
done, a failed upload or submit makes the release run fail red, with Google's
own error message in the log.

## Before you start

1. Make sure you are signed in to the Google account that owns the extension
   in the
   [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole/).
   The extension already exists there (version 1.4.3 was submitted by hand),
   which is required: the API cannot create a new store item.
2. Make sure
   [2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification)
   is on for that account. Google blocks publishing without it.

## One-time setup

1. In the Developer Dashboard, open **Publisher → Settings** and copy
   your **Publisher ID** (it looks like
   `a1b2c3d4-e5f6-7890-abcd-ef1234567890`). Keep it in a note for step 5.
2. Open
   [Google Cloud Shell](https://console.cloud.google.com/?cloudshell=true)
   in your browser and wait for the prompt at the bottom. You do not need
   `gcloud` on your Mac. This setup uses no paid Google service.
3. Paste the whole script below into Cloud Shell and press Enter. It takes a
   minute or two. It is safe to run again: it reuses anything that already
   exists instead of creating duplicates. The script uses a Google Cloud
   project called `supermarket-unit-value-cws`. If it stops and says that ID
   is taken by someone else, type `export PROJECT_ID=some-other-id`, press
   Enter, then paste and run the script again. The script runs inside
   parentheses, so if anything fails it stops with its error message visible
   instead of closing your Cloud Shell session.

   ```bash
   (
   set -euo pipefail

   PROJECT_ID="${PROJECT_ID:-supermarket-unit-value-cws}"
   REPO="mcsdevv/supermarket-unit-value"
   SA_ID="chrome-web-store-publisher"
   POOL_ID="github-actions"
   PROVIDER_ID="github"
   SA_EMAIL="${SA_ID}@${PROJECT_ID}.iam.gserviceaccount.com"

   echo "Using Google Cloud project: $PROJECT_ID"

   # Project: reuse it if it already exists.
   if gcloud projects describe "$PROJECT_ID" >/dev/null 2>&1; then
     echo "Project already exists, reusing it."
   else
     gcloud projects create "$PROJECT_ID" --name="Supermarket Unit Value" --quiet || {
       echo "ERROR: I could not create or open project '$PROJECT_ID'."
       echo "It is probably taken by someone else. Run:"
       echo "  export PROJECT_ID=pick-a-different-id"
       echo "then run this script again. Project IDs use lowercase letters, numbers and hyphens."
       exit 1
     }
   fi
   gcloud config set project "$PROJECT_ID" >/dev/null

   # APIs this setup needs (all free).
   echo "Enabling APIs..."
   gcloud services enable \
     chromewebstore.googleapis.com \
     iam.googleapis.com \
     iamcredentials.googleapis.com \
     sts.googleapis.com \
     cloudresourcemanager.googleapis.com \
     --quiet

   # Service account: the identity GitHub will act as. It needs no Google
   # Cloud roles; the Chrome Web Store permission comes from step 5 below.
   if gcloud iam service-accounts describe "$SA_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
     echo "Service account already exists, reusing it."
   else
     gcloud iam service-accounts create "$SA_ID" --project="$PROJECT_ID" \
       --display-name="Chrome Web Store publisher (GitHub Actions)" --quiet
   fi

   # Workload Identity Federation: lets GitHub prove "I am the
   # supermarket-unit-value repo on main" and borrow the service account for
   # about an hour. No key file is created.
   if gcloud iam workload-identity-pools describe "$POOL_ID" \
       --location=global --project="$PROJECT_ID" >/dev/null 2>&1; then
     echo "Workload identity pool already exists, reusing it."
   else
     gcloud iam workload-identity-pools create "$POOL_ID" \
       --location=global --project="$PROJECT_ID" \
       --display-name="GitHub Actions" \
       --description="GitHub Actions for ${REPO}" --quiet
   fi

   ATTRIBUTE_MAPPING="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_owner=assertion.repository_owner,attribute.ref=assertion.ref"
   ATTRIBUTE_CONDITION="assertion.repository=='${REPO}' && assertion.ref=='refs/heads/main'"

   if gcloud iam workload-identity-pools providers describe "$PROVIDER_ID" \
       --location=global --workload-identity-pool="$POOL_ID" \
       --project="$PROJECT_ID" >/dev/null 2>&1; then
     echo "Provider already exists, refreshing its repo/branch rule."
     gcloud iam workload-identity-pools providers update-oidc "$PROVIDER_ID" \
       --location=global --workload-identity-pool="$POOL_ID" \
       --project="$PROJECT_ID" \
       --attribute-condition="$ATTRIBUTE_CONDITION" --quiet
   else
     gcloud iam workload-identity-pools providers create-oidc "$PROVIDER_ID" \
       --location=global --workload-identity-pool="$POOL_ID" \
       --project="$PROJECT_ID" \
       --issuer-uri="https://token.actions.githubusercontent.com" \
       --attribute-mapping="$ATTRIBUTE_MAPPING" \
       --attribute-condition="$ATTRIBUTE_CONDITION" --quiet
   fi

   PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" \
     --format='value(projectNumber)')"
   PROVIDER_NAME="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/providers/${PROVIDER_ID}"

   # Only this repo (on main, per the rule above) may borrow the service account.
   gcloud iam service-accounts add-iam-policy-binding "$SA_EMAIL" \
     --project="$PROJECT_ID" \
     --role="roles/iam.workloadIdentityUser" \
     --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/attribute.repository/${REPO}" \
     --quiet

   echo ""
   echo "Done with Google Cloud. Now paste exactly these things:"
   echo ""
   echo "1) Chrome Web Store Developer Dashboard -> Publisher -> Settings:"
   echo "   add this service account email:"
   echo "     ${SA_EMAIL}"
   echo ""
   echo "2) GitHub repository -> Settings -> Secrets and variables -> Actions ->"
   echo "   Variables tab -> New repository variable (three variables):"
   echo "     CWS_WORKLOAD_IDENTITY_PROVIDER = ${PROVIDER_NAME}"
   echo "     CWS_SERVICE_ACCOUNT            = ${SA_EMAIL}"
   echo "     CWS_PUBLISHER_ID               = <Publisher ID from step 1 of the guide>"
   echo ""
   )
   ```

4. In the Developer Dashboard, go to **Publisher → Settings** and add the service account
   email the script printed, then save. This is the only store setting you
   need to touch, and it is what gives the automated runs permission to
   publish. Google allows only one service account per publisher account: if
   one is already listed there, stop and ask before replacing it.
5. In GitHub, open this repository's **Settings → Secrets and variables →
   Actions → Variables** tab and create the three repository variables
   exactly as printed by the script: `CWS_WORKLOAD_IDENTITY_PROVIDER`,
   `CWS_SERVICE_ACCOUNT`, and `CWS_PUBLISHER_ID` (the Publisher ID from step
   1). Use the **Variables** tab, not Secrets: these values are names, not
   passwords, and there is nothing secret to store.
6. Test it. In GitHub, open the **Actions** tab, choose the **Release**
   workflow, click **Run workflow**, leave the branch on `main`, choose
   `check`, and run it. A green run whose log shows your published and
   submitted versions means the credentials work. Nothing is uploaded by a
   check. If it fails with a permission error in the first minute, wait a
   moment and run the check again: Google sometimes needs a little time to
   apply the new permissions.

That is all. From the next release on, when semantic-release creates a new
version, the workflow uploads that release's zip and submits it for review
with no further steps.

## Retrying a release by hand

If a store submission failed (for example because an earlier version was
still in review), fix the cause, then:

1. GitHub **Actions** tab → **Release** workflow → **Run workflow**.
2. Keep the branch on `main` (the Google trust rule only allows `main`).
3. Choose `publish` and enter the existing release tag, e.g. `v1.4.4`.
4. Run it. This downloads that GitHub release's zip and submits it to the
   store.

Do not use this for version 1.4.3: it was already submitted by hand, so the
store rejects a second submission of it while it is in review.

## If something goes wrong

- **Permission or authentication errors on the first check:** wait a minute
  and run the `check` again, then double-check the three variable names and
  values in step 5 (spelling matters, values have no spaces around them).
- **`PUBLISHER_CONDITION_NOT_MET`:** Google is missing something on the
  publisher account, usually 2-Step Verification. The error message in the
  run log includes a link to fix it.
- **The store says a previous version is still in review:** wait for that
  review to finish (or cancel the submission in the Developer Dashboard),
  then retry with a `publish` run as above.
- **Runs triggered from a branch other than `main` cannot publish:** that is
  deliberate. The Google trust rule only allows this repository's `main`
  branch.

## How it works

- GitHub Actions asks GitHub for a short-lived identity token that says
  which repository and branch the run came from.
- Google Cloud Workload Identity Federation accepts that token only for
  `mcsdevv/supermarket-unit-value` on `main`, and lets the run borrow a
  Google Cloud service account for about an hour. No service account key is
  ever created or stored.
- That service account's email is added to the publisher account in the
  Developer Dashboard, which is what authorises it to use the Chrome Web
  Store API.
- [scripts/publish-chrome-web-store.mjs](../scripts/publish-chrome-web-store.mjs)
  then calls the current Chrome Web Store API v2: upload the zip, wait for
  the upload to finish if needed, and submit for review at 100% rollout.
  A manual `check` only reads the item status. Access tokens are never
  printed.

## References

- [Chrome Web Store API v2 migration guide](https://developer.chrome.com/docs/webstore/api/migration)
  (v1 deprecation timeline, publisher ID, endpoint changes)
- [Use the Chrome Web Store API](https://developer.chrome.com/docs/webstore/using-api)
  (OAuth scopes, prerequisites)
- [Use a service account with the Chrome Web Store API](https://developer.chrome.com/docs/webstore/service-accounts)
  (service account support, adding it in the Developer Dashboard)
- [media.upload](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/media/upload),
  [items.publish](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish),
  and [items.fetchStatus](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchStatus)
  API references
- [Configure Workload Identity Federation with deployment pipelines](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)
  (GitHub pool/provider commands, repo/branch attribute condition, impersonation binding)
- [google-github-actions/auth](https://github.com/google-github-actions/auth)
  (`token_format: access_token` and `access_token_scopes` inputs)
