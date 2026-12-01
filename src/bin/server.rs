//! The web server binary. Thin shell around [`pdf_unlocker::server::run`].

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    pdf_unlocker::server::run().await
}
