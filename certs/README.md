# Custom CA certificates (optional)

If your network uses a **TLS-intercepting / inspecting proxy** (common on corporate networks),
the Docker build can't download Rust crates because the container doesn't trust your proxy's root
certificate — cargo fails with:

```
[60] SSL peer certificate ... : self signed certificate in certificate chain
```

**Fix:** drop your corporate root CA here as a PEM file with a `.crt` extension, then rebuild:

```bash
cp /Library/Experian/Certificates/cacert.pem certs/corporate-ca.crt
docker compose up --build
```

The Dockerfile copies everything in this folder into the build image's trust store and runs
`update-ca-certificates`, so cargo (and anything else) will trust it.

- Files here (except this README and `.gitkeep`) are **git-ignored** — your CA never gets committed.
- On a normal network with no interception, leave this folder empty; the build works as-is.
