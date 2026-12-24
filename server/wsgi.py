"""Keep Render's existing entry point and pass SIGTERM directly to Node."""
import os
from pathlib import Path

if __name__ == "__main__":
    os.chdir(Path(__file__).resolve().parents[1])
    os.execlp("node", "node", "services/api/start.js")
