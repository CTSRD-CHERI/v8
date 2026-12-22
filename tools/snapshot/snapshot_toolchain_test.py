# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from remote_runner import RemoteRunner


class SnapshotToolchainTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("gn"), "GN is required")
    def test_target_tools_with_explicit_host_toolchain(self):
        v8_root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            (root / ".gn").write_text('buildconfig = "//build/config.gn"\n')
            config = root / "build" / "config"
            config.mkdir(parents=True)
            (config.parent / "config.gn").write_text(
                'set_default_toolchain("//:target")\n'
                'current_os = "freebsd"\n'
                'current_cpu = "arm64"\n')
            (config / "cheri.gni").write_text("is_cheri = false\n")
            (config / "v8_target_cpu.gni").write_text(
                'v8_current_cpu = "arm64"\n')
            (root / "gni").mkdir()
            shutil.copy(v8_root / "gni" / "snapshot_toolchain.gni", root / "gni")
            (root / "BUILD.gn").write_text(
                'import("//gni/snapshot_toolchain.gni")\n'
                'assert(v8_generator_toolchain == "//:host")\n'
                'assert(v8_mksnapshot_toolchain == "//:target")\n'
                'group("snapshot") {}\n'
                'toolchain("target") {\n'
                '  tool("stamp") {\n'
                '    command = "touch {{output}}"\n'
                '  }\n'
                '}\n')
            result = subprocess.run(
                ["gn", "gen", str(root / "out"), f"--root={root}",
                 '--args=v8_snapshot_on_target = true '
                 'v8_snapshot_toolchain = "//:host"'],
                cwd=v8_root, capture_output=True, text=True)
            self.assertEqual(0, result.returncode, result.stdout + result.stderr)


class RemoteRunnerTest(unittest.TestCase):
    @staticmethod
    def run_locally(runner, command, *, check=True):
        subprocess.run(["sh", "-c", command], check=check)

    def test_overlapping_invocations_keep_their_own_outputs(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "remote"
            first = RemoteRunner("board", 22, "key", root)
            second = RemoteRunner("board", 22, "key", root)
            with mock.patch.object(RemoteRunner, "_ssh", self.run_locally):
                with first:
                    first.run(["sh", "-c", "printf debug > embedded.S"])
                    with second:
                        second.run(["sh", "-c", "printf release > embedded.S"])
                        self.assertEqual(
                            "debug", (first.directory / "embedded.S").read_text())
                        self.assertEqual(
                            "release", (second.directory / "embedded.S").read_text())
                    self.assertTrue(first.directory.is_dir())
                self.assertEqual([], list(root.iterdir()))

    def test_failed_generator_removes_its_private_directory(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            runner = RemoteRunner("board", 22, "key", root)
            with mock.patch.object(RemoteRunner, "_ssh", self.run_locally):
                with self.assertRaises(subprocess.CalledProcessError):
                    with runner:
                        runner.run(["false"])
            self.assertEqual([], list(root.iterdir()))


if __name__ == "__main__":
    unittest.main()
