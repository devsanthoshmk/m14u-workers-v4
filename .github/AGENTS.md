# Android artifact workflow

- Build with the checked-in pnpm lockfile and the same `android:build` command used locally so the APK includes freshly built web assets.
- **Paths:** Keep workflow definitions here. Shell steps run under `m14u/`; paths passed to checkout, cache, and artifact actions are relative to the GitHub workspace unless the action says otherwise.
- **Release:** Manual debug builds upload a debug artifact. Stable tags publish only the verified release-signed APK. Read [the release procedure](../m14u/docs/CAPACITOR.md#github-releases) before changing signing, versioning, or publication.
