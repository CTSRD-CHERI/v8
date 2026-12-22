# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.

"""Stage a generator and its outputs in a private directory on an SSH host."""

import shlex
import subprocess
import uuid
from pathlib import Path


def expand_path(value):
    return Path(value.replace(r"\~", "~")).expanduser()


class RemoteRunner:
    def __init__(self, host, port, key, root):
        self.host = host
        self.root = root
        self.directory = root / f"v8-generator-{uuid.uuid4().hex}"
        self.options = [
            "-i", str(key), "-o", "StrictHostKeyChecking=no",
            "-o", "UserKnownHostsFile=/dev/null",
        ]
        self.port = str(port)

    def _ssh(self, command, *, check=True):
        subprocess.run(["ssh", "-p", self.port, *self.options, self.host,
                        command], check=check)

    def __enter__(self):
        self._ssh(shlex.join(["mkdir", "-p", "--", str(self.root)]) + " && " +
                  shlex.join(["mkdir", "--", str(self.directory)]))
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self._ssh(shlex.join(["rm", "-rf", "--", str(self.directory)]),
                  check=False)

    def _path(self, path):
        path = Path(path)
        if path.is_absolute() or ".." in path.parts:
            raise ValueError(f"Expected a path relative to the build directory: {path}")
        return self.directory / path

    def mkdir(self, paths):
        self._ssh(shlex.join(["mkdir", "-p", "--"] +
                             [str(self._path(path)) for path in paths]))

    def upload(self, files, destination):
        self.mkdir([destination])
        target = f"{self.host}:{self._path(destination)}/"
        subprocess.run(["scp", "-P", self.port, *self.options,
                        *map(str, files), target], check=True)

    def download(self, remote, local):
        local.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["scp", "-P", self.port, *self.options,
                        f"{self.host}:{self._path(remote)}", str(local)],
                       check=True)

    def run(self, command):
        self._ssh(shlex.join(["cd", str(self.directory)]) + " && " +
                  shlex.join(command))
