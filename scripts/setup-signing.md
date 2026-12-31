# Signing setup (one time per user)

Every generated app for a user is signed with the same keystore, so updates
install in place and Play accepts new versions. The keystore lives ONLY as
encrypted GitHub Actions secrets in the user's repo + a backup the user
keeps. We never see it. **Losing it means users can't update in place** —
back it up.

## 1. Generate the keystore

Needs a JDK (`keytool`). In the builder app this step is automated on-device;
manually:

```bash
keytool -genkeypair -v \
  -keystore release.keystore \
  -alias upload \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=Your Name, O=You, C=US"
# choose strong passwords; store them in a password manager
```

## 2. Add GitHub Actions secrets

Repo → Settings → Secrets and variables → Actions → New repository secret:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 release.keystore` output |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | `upload` |
| `ANDROID_KEY_PASSWORD` | key password |

Or with the GitHub CLI:

```bash
base64 -w0 release.keystore | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD   # prompts
gh secret set ANDROID_KEY_ALIAS --body upload
gh secret set ANDROID_KEY_PASSWORD       # prompts
```

## 3. Back up

Keep `release.keystore` + passwords somewhere safe (password manager /
encrypted drive). Delete the local copy from any shared machine.

## 4. Build

Actions tab → "Build Android app" → Run workflow → tag `v1.0.0`.
The signed APK/AAB land in GitHub Releases; open the APK link on the phone
to install (allow installs from browser once).
