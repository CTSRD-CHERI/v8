#!/usr/bin/env python3
# Copyright 2025 CTSRD-CHERI. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.

"""Run mksnapshot on an SSH host and retrieve the requested build outputs."""

import argparse
import subprocess
import sys
from pathlib import Path

from remote_runner import RemoteRunner, expand_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", action="append", type=Path, default=[])
    parser.add_argument("hostname")
    parser.add_argument("port", type=int)
    parser.add_argument("keyfile", type=expand_path)
    parser.add_argument("remote_dir", type=expand_path)
    parser.add_argument("mksnapshot", type=expand_path)
    parser.add_argument("snapshot_blob", type=expand_path)
    parser.add_argument("embedded_s", type=expand_path)
    parser.add_argument("snapshot_cc", type=expand_path)
    parser.add_argument("builtins_effects_cc", type=expand_path)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()

    for path in (args.mksnapshot, args.keyfile):
        if not path.is_file():
            parser.error(f"File does not exist: {path}")
    if not args.command:
        parser.error("Missing mksnapshot command.")

    outputs = [args.embedded_s]
    for option, output in (
        ("--startup_blob", args.snapshot_blob),
        ("--startup_src", args.snapshot_cc),
        ("--builtins-effects-src", args.builtins_effects_cc),
    ):
        if any(arg == option or arg.startswith(f"{option}=") for arg in args.command):
            outputs.append(output)

    try:
        with RemoteRunner(args.hostname, args.port, args.keyfile,
                          args.remote_dir) as runner:
            binary_dir = args.mksnapshot.parent
            runner.upload([args.mksnapshot, *binary_dir.glob("*.so")],
                          binary_dir)
            remote_inputs = {}
            for index, source in enumerate(args.input):
                if source.name in ("icudtl.dat", "icudtb.dat"):
                    # ICU looks for its data next to the executable.
                    runner.upload([source], binary_dir)
                else:
                    directory = Path("inputs") / str(index)
                    runner.upload([source], directory)
                    remote_inputs[str(source)] = str(directory / source.name)
            runner.mkdir({output.parent for output in outputs})
            runner.run(["chmod", "+x", str(args.mksnapshot)])
            runner.run([remote_inputs.get(arg, arg) for arg in args.command])
            for output in outputs:
                runner.download(output, output)
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        print(f"Remote mksnapshot failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
