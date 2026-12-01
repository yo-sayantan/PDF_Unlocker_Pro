// Embeds the Windows icon/metadata into the native GUI binary. No-op everywhere else.
// `winres` is a build-dependency only for the windows target (see Cargo.toml), so the
// `extern crate` is gated too — otherwise non-windows builds would try to link it.
#[cfg(windows)]
extern crate winres;

#[cfg(windows)]
fn main() {
    // Only embed resources when the icon exists (keeps `cargo build` green without assets).
    if std::path::Path::new("assets/icon.ico").exists() {
        let mut res = winres::WindowsResource::new();
        res.set_icon("assets/icon.ico");
        let _ = res.compile();
    }
}

#[cfg(not(windows))]
fn main() {}
