#!/usr/bin/env python3
# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.
"""Run mkgrokdump on a remote Morello runner and pull back v8heapconst.py.

mkgrokdump computes heap object offsets using the target layout (tagged size,
capability representation, page layout). When cross-compiling for purecap the
generator-toolchain binary describes the *host* layout, so the resulting
v8heapconst.py does not match the target heap. Running the target binary on a
Morello machine produces a matching table.

This mirrors tools/snapshot/remote_mksnapshot.py. It assumes the current
working directory is root_build_dir.
"""

import argparse
import glob
import os
import subprocess
import sys
from pathlib import Path
from typing import Iterable


def clean_and_expand_path(s: str) -> Path:
    s = s.replace('\\~', '~')
    return Path(os.path.expanduser(s))


def run(cmd: Iterable[str], check: bool = True, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, check=check, **kwargs)


def scp_to_remote(files: Iterable[Path], ssh_key: Path, host: str, port: int,
                  remote_dir: str) -> None:
    run(["ssh", "-i", str(ssh_key), "-p", str(port), host,
         f"mkdir -p {remote_dir}"])
    for f in files:
        if f.exists():
            run([
                "scp", "-i", str(ssh_key), "-P", str(port),
                "-o", "StrictHostKeyChecking=no",
                "-o", "UserKnownHostsFile=/dev/null",
                str(f), f"{host}:{remote_dir}/"
            ])
        else:
            print(f"[WARN] File does not exist, skipping: {f}")


def scp_from_remote(files: Iterable[str], ssh_key: Path, host: str, port: int,
                    local_dir: str) -> None:
    run(["mkdir", "-p", local_dir])
    for f in files:
        run([
            "scp", "-i", str(ssh_key), "-P", str(port),
            "-o", "StrictHostKeyChecking=no",
            "-o", "UserKnownHostsFile=/dev/null",
            f"{host}:{f}", f"{local_dir}/"
        ], check=False)


def ssh_run(cmd: str, ssh_key: Path, host: str, port: int,
            check: bool = True) -> subprocess.CompletedProcess:
    return run([
        "ssh", "-i", str(ssh_key), "-p", str(port),
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=/dev/null",
        host, cmd
    ], check=check)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hostname", help="Hostname or user@hostname")
    parser.add_argument("port", type=int, help="SSH port", default=22)
    parser.add_argument("keyfile", type=clean_and_expand_path,
                        help="Path to SSH private key")
    parser.add_argument("remote_dir", type=clean_and_expand_path,
                        help="Remote directory for artifacts", default=Path("~"))
    parser.add_argument("mkgrokdump", type=clean_and_expand_path,
                        help="Path to the target mkgrokdump executable")
    parser.add_argument("outfile", type=clean_and_expand_path,
                        help="Path to the generated v8heapconst.py")
    args = parser.parse_args()

    for path in (args.mkgrokdump, args.keyfile):
        if not path.exists():
            parser.error(f"Path does not exist: {path}")

    remote_out = f"{args.remote_dir}/{args.outfile.name}"

    try:
        # Component builds need the shared libraries next to the executable.
        scp_to_remote([Path(s) for s in glob.glob("*.so")], args.keyfile,
                      args.hostname, args.port,
                      f"{args.remote_dir}/{args.mkgrokdump.parent}")
        scp_to_remote([args.mkgrokdump], args.keyfile, args.hostname, args.port,
                      f"{args.remote_dir}/{args.mkgrokdump.parent}")
        ssh_run(f"chmod +x {args.remote_dir}/{args.mkgrokdump}",
                args.keyfile, args.hostname, args.port)

        remote_cmd = (f"cd {args.remote_dir} && "
                      f"{args.remote_dir}/{args.mkgrokdump} "
                      f"--outfile {remote_out}")
        ssh_run(remote_cmd, args.keyfile, args.hostname, args.port)

        scp_from_remote([remote_out], args.keyfile, args.hostname, args.port,
                        str(args.outfile.parent))
        return 0
    except Exception as e:
        print(f"[ERROR] {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
