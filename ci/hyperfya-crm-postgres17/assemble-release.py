#!/usr/bin/env python3
"""Assemble a review-only, deterministic source bundle. Never deploy or migrate."""
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tarfile
import tempfile
import zipfile

BASE = "ci/hyperfya-crm-postgres17/"
VERIFIED_COMMIT = "4c3f7a01c7cd9a6b0a413fa3d3608c86dfd38993"
APP_TREE = "9ddf14b5209675b71382cef6afecd5a87dd51993"
OVERLAY = {
    "install-route.mjs": "5433b4aa385929c8c512bbb42dd3674e1003e2a6",
    "intake-handler.mjs": "b5c04453c77b673feb80c33e4610d290f9bdda3e",
    "intake-handler.d.mts": "bbe9609288749dce4682fe30575c461dd1d5ce14",
    "route.candidate.ts": "42044810ad02f77d8ea6f5288b7b92edeae8da71",
}
ARCHIVES = {
    "v3.2-test-kit.tar.gz": "9c1ae01c849621e16c536b854196a78cd64b7da1aa70636ef421134885dcdad4",
    "v2.2-client.tar.gz": "241b65c4409e6b110334559f3c655f907030426cc34519517da11d031affb424",
}

def git(*args):
    return subprocess.check_output(["git", *args])

def sha(data):
    return hashlib.sha256(data).hexdigest()

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

def safe_files(raw):
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:*") as tf:
        seen=set()
        for m in tf:
            name=PurePosixPath(m.name)
            require(not name.is_absolute() and ".." not in name.parts, "unsafe archive path")
            if m.isdir():
                continue
            require(m.isfile() and name.parts and str(name) not in seen, "unsupported or duplicate archive member")
            seen.add(str(name))
            require(m.size <= 20_000_000, "archive member too large")
            yield str(name), tf.extractfile(m).read()

def put(root, name, data):
    target=root/name
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_bytes(data)

def archive_member(raw, name):
    matches=[data for path,data in safe_files(raw) if path==name]
    require(len(matches)==1, "missing exact archive member: "+name)
    return matches[0]

def assemble(output):
    require(not output.exists(), "refusing to overwrite output")
    head=git("rev-parse","HEAD").decode().strip()
    require(git("rev-parse","HEAD:apps/auth").decode().strip()==APP_TREE,"application tree changed; reverify before assembly")
    with tempfile.TemporaryDirectory(prefix="hyperfya-rc-") as td:
        scratch=Path(td)
        for name,data in safe_files(git("archive","--format=tar","--prefix=apps/auth/","HEAD:apps/auth")):
            require(name.startswith("apps/auth/"), "unexpected application archive member")
            put(scratch,name,data)
        for name,expected in OVERLAY.items():
            path=BASE+name
            require(git("rev-parse","HEAD:"+path).decode().strip()==expected,"overlay drift: "+name)
            put(scratch,path,git("show","HEAD:"+path))
        subprocess.run(["node",BASE+"install-route.mjs"],cwd=scratch,check=True)
        # Use isolated placeholders, not the existing tracked hosted-project example.
        put(scratch,"apps/auth/.env.example",b"""# REVIEW ONLY. Use isolated staging credentials after approval.
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54391
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=replace_with_staging_publishable_key
NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3000
# Server-only; never prefix either credential with NEXT_PUBLIC_.
SUPABASE_SERVICE_ROLE_KEY=
HYPERFYA_LEAD_INGEST_SECRET=
""")
        blobs={}
        for name,expected in ARCHIVES.items():
            data=git("show","HEAD:"+BASE+name)
            require(sha(data)==expected,"archive digest mismatch: "+name)
            blobs[name]=data
        # Keep candidate SQL outside the application's automatic migration path.
        put(scratch,"database-review/organization_crm.candidate.sql",archive_member(blobs["v3.2-test-kit.tar.gz"],"organization_crm.candidate.sql"))
        put(scratch,"python/v2.2-client.tar.gz",blobs["v2.2-client.tar.gz"])
        for name in ("intake.py","secure_sync.py"):
            put(scratch,"python/client/"+name,archive_member(blobs["v2.2-client.tar.gz"],name))
        # Optional companion module from the original client bundle.
        for name,data in safe_files(blobs["v2.2-client.tar.gz"]):
            if name=="lead_sync.py":
                put(scratch,"python/client/"+name,data)
        put(scratch,"RELEASE-REVIEW.md",git("show","HEAD:docs/CONSOLIDATED_RELEASE_REVIEW.md"))
        files={}
        for base in ("apps/auth","database-review","python"):
            for file in sorted((scratch/base).rglob("*")):
                if not file.is_file():
                    continue
                rel=file.relative_to(scratch).as_posix()
                require(not any(x in file.parts for x in ("node_modules",".next","__pycache__")),"unexpected build output")
                require(not file.name.startswith(".env") or file.name==".env.example","unexpected environment file")
                require(file.suffix.lower() not in {".pem",".key",".p12",".pfx"},"unexpected credential file")
                files[rel]=file.read_bytes()
        files["RELEASE-REVIEW.md"]=(scratch/"RELEASE-REVIEW.md").read_bytes()
        manifest={"release":"consolidated-review-only","source_commit":head,"prior_verified_integration_commit":VERIFIED_COMMIT,
                  "application_tree":APP_TREE,"automatic_deploy":False,"migration_applied":False,
                  "files":{name:sha(data) for name,data in sorted(files.items())}}
        files["MANIFEST.json"]=(json.dumps(manifest,indent=2,sort_keys=True)+"\n").encode()
        with zipfile.ZipFile(output,"x",compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
            for name,data in sorted(files.items()):
                info=zipfile.ZipInfo(name,date_time=(1980,1,1,0,0,0))
                info.compress_type=zipfile.ZIP_DEFLATED
                info.external_attr=0o100644<<16
                z.writestr(info,data)
        with zipfile.ZipFile(output) as z:
            require(z.testzip() is None,"archive integrity failure")
            require(set(z.namelist())==set(files),"archive file mismatch")
            for name,digest in manifest["files"].items():
                require(sha(z.read(name))==digest,"manifest verification failed: "+name)
        print("PASS: deterministic source assembly and manifest verification; no migration or deployment.")

if __name__=="__main__":
    if len(sys.argv)!=2:
        raise SystemExit("Usage: python3 ci/hyperfya-crm-postgres17/assemble-release.py OUTPUT.zip")
    assemble(Path(sys.argv[1]).resolve())
