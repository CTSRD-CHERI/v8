#!/usr/bin/env python3
# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.

"""Generate heap constants with the target mkgrokdump on an SSH host."""

import argparse
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "snapshot"))
from remote_runner import RemoteRunner, expand_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hostname")
    parser.add_argument("port", type=int)
    parser.add_argument("keyfile", type=expand_path)
    parser.add_argument("remote_dir", type=expand_path)
    parser.add_argument("mkgrokdump", type=expand_path)
    parser.add_argument("outfile", type=expand_path)
    parser.add_argument("--snapshot-blob", type=Path)
    args = parser.parse_args()

    for path in (args.mkgrokdump, args.keyfile):
        if not path.is_file():
            parser.error(f"File does not exist: {path}")

    try:
        with RemoteRunner(args.hostname, args.port, args.keyfile,
                          args.remote_dir) as runner:
            binary_dir = args.mkgrokdump.parent
            files = [args.mkgrokdump, *binary_dir.glob("*.so")]
            if args.snapshot_blob is not None:
                files.append(args.snapshot_blob)
            runner.upload(files, binary_dir)
            runner.run(["chmod", "+x", str(args.mkgrokdump)])
            runner.run([f"./{args.mkgrokdump}", "--outfile", args.outfile.name])
            runner.download(args.outfile.name, args.outfile)
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        print(f"Remote mkgrokdump failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
