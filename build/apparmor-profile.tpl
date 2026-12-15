abi <abi/4.0>,
include <tunables/global>

# electron-builder's own profile, attached to the real Electron binary. build/afterPackHook.js puts a shell wrapper where
# the binary was, and Ubuntu 24.04 only lets a program make the user namespace for Chromium's sandbox if a profile allows it.
profile "${executable}" "/opt/${sanitizedProductName}/${executable}-bin" flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/${executable}>
}
