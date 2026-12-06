# Allow Copy on the Chrome Web Store

## Publisher setup

1. Use the existing **Allow Copy** item in the Chrome Web Store Developer Dashboard. Complete its listing and privacy details before the first automated submission. Make sure the next release version is higher than the version listed in the **Package** tab.
2. In Google Cloud, enable the **Chrome Web Store API** and the **IAM Service Account Credentials API**. [Link a service account to the publisher](https://developer.chrome.com/docs/webstore/service-accounts). Use Workload Identity Federation, not a service account key. Restrict the provider to `narumiruna/allow-copy` on `refs/heads/main`. If you also restrict the workflow or event, allow `.github/workflows/release.yml` on `main` for `push` and `workflow_dispatch`. Grant that GitHub identity `roles/iam.workloadIdentityUser` on the service account.
3. In GitHub, open **Settings → Secrets and variables → Actions**. Set the following values:

   | Kind | Name | Value |
   | --- | --- | --- |
   | Secret | `PAT_TOKEN` | A fine-grained token for this repository with **Contents: Read and write** and **Pull requests: Read and write**. Changesets uses this token to update release pull requests and trigger their CI. |
   | Variable | `GCP_WIF_PROVIDER` | The full provider name: `projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/providers/PROVIDER_ID`. |
   | Variable | `CWS_SERVICE_ACCOUNT` | The linked service account email. |
   | Variable | `CWS_PUBLISHER_ID` | The Publisher ID from the Developer Dashboard publisher settings. |
   | Variable | `CWS_EXTENSION_ID` | The Item ID from the Allow Copy **Package** tab. |

## Submission and recovery

Before you merge a Changesets release pull request, run the [manual Chrome check](docs/TESTING.md#manual-chrome-check) on its production build. The workflow verifies the root Manifest V3 file and its version, then submits the ZIP attached to the matching stable GitHub Release. Pushes that find the ZIP already attached do not submit it again.

If the store submission fails, check the Developer Dashboard before you re-run the failed job. To retry the current Changesets release when no Changesets are pending, manually run **Release** from `main`. The submission step skips a version that is already published or pending review. It stops if another upload or review is active or if a submission is staged. Check the dashboard for the review result and public availability.

## Store listing

- **Name:** Allow Copy
- **Short description:** Enable copying and text selection on websites that disable these features.
- **Single purpose:** Restore standard text interactions on pages and sites the user enables.
- **Detailed description:** Restore copying, text selection, right-click menus, and normal cursor behavior on sites that restrict them.

  Open the Allow Copy toolbar popup and choose **Enable on this page only** to restore these interactions without granting lasting access. Temporary fixes apply only to the main page, not embedded frames. They stop when you choose **Stop on this page**, reload, navigate to a different document, or close the tab.

  For repeat visits, turn on **Enable for this site** and approve Chrome's access prompt for that hostname. Use **Advanced Options** to choose which fixes to save for the site.

  Open **Manage site access** to see your saved preferences and this device's access separately. **Pause** turns off the synced site preference but keeps your configured fixes and access. **Revoke access on this device** removes the local grant but keeps your saved preference and fixes. Reload affected pages if Allow Copy cannot confirm that it removed persistent fixes. Allow Copy does not track browsing activity.
- **Primary language:** English
- **Support:** [GitHub Issues](https://github.com/narumiruna/allow-copy/issues)
- **Homepage:** [Allow Copy](https://github.com/narumiruna/allow-copy)
- **Assets:** Use `src/images/icon128.png` as the 128×128 icon. Confirm the dashboard has at least one current screenshot at 1280×800 or 640×400.

Confirm the listing category, publisher, contact email, visibility, distribution regions, and public privacy policy URL in the Developer Dashboard. See [GitHub Releases](https://github.com/narumiruna/allow-copy/releases) for release notes and the Developer Dashboard for store status.

## Permissions and privacy

Temporary enablement and site access management do not add browser permissions.

| Permission | Why Allow Copy needs it |
| --- | --- |
| `activeTab` | Detect restrictions and apply temporary fixes on the current page when the user opens the toolbar popup. |
| `storage` | Save the user's settings and keep pending requests if the permission prompt closes the popup. |
| `scripting` | Restore the user's selected interactions on enabled pages. |
| `webNavigation` | Restore the selected interactions after navigation on enabled sites. |
| Optional HTTP and HTTPS host access | Request persistent access to a hostname only when the user enables that site. |

Allow Copy does not collect browsing history or page content and does not use analytics. Chrome sync can transfer the hostnames the user enables or configures and their selected options between signed-in Chrome profiles. Disclose this sync behavior in the dashboard and the public privacy policy.
