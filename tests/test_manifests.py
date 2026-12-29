import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]


def load(name):
    return json.loads((ROOT / name).read_text())


def env(block):
    return {entry["key"]: entry["value"] for entry in block.get("env", [])}


class N8nStack(unittest.TestCase):
    def test_stack_only_exposes_the_n8n_router(self):
        manifests = {file.relative_to(ROOT).as_posix() for file in ROOT.rglob(".block")}
        self.assertEqual(manifests, {".block", "postgres/.block", "postgres/secret/.block", "secret/.block"})
        router = load(".stack")
        self.assertEqual(router["endpoints"], [{"port": 80, "protocol": "tcp"}])
        self.assertEqual(router["args"], ["reverse-proxy", "--from", ":80", "--to", "127.0.0.1:80"])
        self.assertEqual(load(".block")["endpoints"], [{"port": 5678, "virtual": 80, "protocol": "tcp"}])
        for filename in manifests:
            path = (ROOT / filename).parent.relative_to(ROOT)
            self.assertEqual(load(filename)["path"], "/" if path == Path(".") else f"/{path.as_posix()}")

    def test_root_has_a_stable_identity_for_dependency_exports(self):
        root = load(".block")
        identity = (root["path"] + root["image"]["name"]).encode()
        self.assertEqual(root["hash"], hashlib.md5(identity).hexdigest())

    def test_private_database_and_shared_keys(self):
        app = env(load(".block"))
        db = env(load("postgres/.block"))
        keys = load("secret/.block")
        link = load("postgres/secret/.block")
        path = (ROOT / "postgres/secret" / link["link"] / ".block").resolve(strict=True)
        self.assertEqual(path, ROOT / "secret/.block")
        self.assertEqual(link["image"], keys["image"])
        self.assertEqual(link["endpoints"], keys["endpoints"])
        self.assertEqual(app["DB_POSTGRESDB_HOST"], "127.0.0.1")
        self.assertEqual(app["DB_POSTGRESDB_DATABASE"], db["POSTGRES_DB"])
        self.assertEqual(app["DB_POSTGRESDB_USER"], db["POSTGRES_USER"])
        self.assertEqual(app["DB_POSTGRESDB_PASSWORD"], db["POSTGRES_PASSWORD"])
        self.assertEqual(app["DB_POSTGRESDB_PASSWORD"], "secret://127.0.0.1:17373/postgres-password")
        self.assertEqual(app["N8N_ENCRYPTION_KEY"], "secret://127.0.0.1:17373/n8n-key")
        self.assertEqual(app["N8N_EDITOR_BASE_URL"], app["WEBHOOK_URL"])
        self.assertEqual(app["N8N_EDITOR_BASE_URL"], "http://127.0.0.1:8081/")
        self.assertEqual(app["N8N_PATH"], "/")
        self.assertEqual([manifest["volumes"][0]["source"] for manifest in (load(".block"), load("postgres/.block"), keys)],
                         ["n8n-state", "n8n-postgres", "n8n-credentials"])

    def test_secret_seed_does_not_rotate_existing_keys(self):
        args = load("secret/.block")["args"]
        with TemporaryDirectory() as directory:
            path = Path(directory, "secrets.json")
            environ = {**os.environ, "MICROSTACKS_SECRET_FILE": str(path)}
            subprocess.run([sys.executable, *args], env=environ, check=True)
            before = path.read_text()
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            subprocess.run([sys.executable, *args], env=environ, check=True)
            self.assertEqual(path.read_text(), before)
            values = json.loads(before)
            self.assertEqual(set(values), {"postgres-password", "n8n-key"})
            self.assertTrue(all(re.fullmatch(r"[0-9a-f]{64}", value) for value in values.values()))

    def test_editor_uses_stock_entrypoint_and_user_managed_ai(self):
        app = load(".block")
        self.assertTrue(app["image"]["name"].startswith("docker.n8n.io/n8nio/n8n@sha256:"))
        self.assertEqual((app["command"], app["args"]), (["n8n"], ["start"]))
        custom = ("N8N_INSTANCE_AI_", "N8N_SANDBOX_SERVICE_", "N8N_CUSTOM_EXTENSIONS",
                  "N8N_DISABLED_MODULES", "NODES_EXCLUDE", "STACKHUB_")
        self.assertFalse(any(key.startswith(custom) for key in env(app)))
        self.assertEqual(app["volumes"], [
            {"type": "volume", "source": "n8n-state", "target": "/home/node/.n8n"},
        ])

    def test_example_workflow_is_inactive_and_requires_bearer_auth(self):
        workflow = load("workflows/openclaw-tools.json")
        self.assertFalse(workflow["active"])
        trigger = workflow["nodes"][0]
        self.assertEqual(trigger["parameters"]["authentication"], "bearerAuth")
        self.assertNotIn("credentials", trigger)


if __name__ == "__main__":
    unittest.main()
