"""Build adapter for the existing Python-based Render service."""
from pathlib import Path
import subprocess

from setuptools import setup
from setuptools.command.build_py import build_py


class BuildService(build_py):
    def run(self):
        root = Path(__file__).resolve().parents[1]
        subprocess.run(
            ["npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
            cwd=root, check=True,
        )
        subprocess.run(
            ["node", "--input-type=module", "-e", "import 'argon2'; import 'fastify';"],
            cwd=root, check=True,
        )
        super().run()


setup(name="gyert-launcher", version="1.0.0", py_modules=["wsgi"],
      cmdclass={"build_py": BuildService})
