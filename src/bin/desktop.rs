//! The legacy desktop binary (CLI / terminal UI, plus the native Windows GUI when built with
//! `--features gui`). Kept working so the remodel doesn't drop existing functionality — it now
//! runs on the same fast [`pdf_unlocker::engine`] as the web service.

use clap::Parser;
#[cfg(not(all(windows, feature = "gui")))]
use clap::CommandFactory;

use pdf_unlocker::cli;
#[cfg(all(windows, feature = "gui"))]
use pdf_unlocker::gui;

fn main() {
    let args: Vec<String> = std::env::args().collect();

    // Arguments present → run the CLI/TUI directly.
    if args.len() > 1 {
        let cli_args = cli::Args::parse();
        cli::run(cli_args);
        return;
    }

    // No arguments:
    #[cfg(all(windows, feature = "gui"))]
    {
        gui::run();
    }
    #[cfg(not(all(windows, feature = "gui")))]
    {
        println!("PDF Unlocker Pro — CLI Mode");
        println!("(The native GUI is Windows-only; the web app is the recommended interface.)");
        println!();
        let mut cmd = cli::Args::command();
        let _ = cmd.print_help();
    }
}
