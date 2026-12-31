# Windows Installer Trust, Authenticode & Antivirus Handling

## Why Windows may call the installer unsafe

The current Electron Builder configuration previously produced Windows EXE files without an Authenticode signing identity. An unsigned installer commonly triggers the Windows SmartScreen "Windows protected your PC" / "unrecognized app" warning because the publisher and file hash have no established reputation. This warning is not, by itself, proof that the file is malware.

SmartScreen reputation and Microsoft Defender Antivirus malware detections are different systems. A specific Defender threat name (for example, Trojan/PUA detection) must be investigated as a separate security incident; do not assume it is a false positive.

## Release signing policy

- Customer-facing Windows Setup and Portable EXEs must both have a valid Authenticode signature.
- Use a genuine code-signing certificate issued by a CA trusted by Windows, with the Code Signing EKU and its private key. Do not use a self-signed certificate, a debug certificate, or a certificate copied from another publisher.
- Keep the PFX and password only in GitHub Actions secrets. Never commit either file or password.
- Configure these repository Actions secrets:
  - `WINDOWS_SIGNING_CERTIFICATE_BASE64`: Base64-encoded PFX bytes (one-line base64 is recommended).
  - `WINDOWS_SIGNING_CERTIFICATE_PASSWORD`: PFX password.
- The unified workflow validates the PFX, private key, validity period and Code Signing EKU, then passes it to electron-builder. It verifies the final Setup and Portable EXEs with Windows Authenticode.
- Test/CI builds may remain unsigned when no certificate is configured, but are explicitly marked CI-only and must not be distributed to customers. The production Windows + Android publication task is blocked unless both Windows signing secrets exist and both EXEs have valid signatures.
- Keep using the same publisher identity for future versions. Signing reduces publisher-trust friction but does not guarantee that SmartScreen warnings disappear immediately; reputation for a new publisher/file may take time to accumulate.

## If Microsoft Defender Antivirus reports a malware name

1. Do not disable Defender, add an exclusion, or tell users to ignore a malware detection.
2. Record the exact detection name, affected filename, SHA-256, Defender protection history entry and Windows version.
3. Preserve the exact installer that triggered the detection. Do not rebuild it before collecting its hash.
4. Submit that exact file through the Microsoft Security Intelligence submission portal as a software developer and request a false-positive review. Wait for Microsoft's determination before redistributing it.
5. Rebuild and rescan the next release after the source of the detection has been investigated.

Official Microsoft guidance:
- SmartScreen reputation for Windows app developers: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation
- Submit a file for Microsoft Defender review: https://www.microsoft.com/en-us/wdsi/filesubmission
- Microsoft Defender developer FAQ: https://learn.microsoft.com/en-us/defender-xdr/developer-faq

## Current completion boundary

The repository now has an Authenticode signing path and a production-release gate. A signed customer installer cannot be produced until the owner configures a valid certificate in the two Actions secrets above. A real antivirus false-positive cannot be confirmed or cleared without the exact detected file and threat name from the affected Windows device.
