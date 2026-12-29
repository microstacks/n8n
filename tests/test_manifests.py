import base64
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
        self.assertEqual(manifests, {".block", "models/.block", "n8n/.block", "n8n/models/.block",
                                    "n8n/postgres/.block", "n8n/postgres/secret/.block", "n8n/secret/.block"})
        self.assertEqual(load(".stack")["endpoints"], [{"port": 80, "protocol": "tcp"}])
        self.assertEqual(load(".block")["endpoints"], [{"port": 8787, "virtual": 80, "protocol": "tcp"}])
        self.assertEqual(load("n8n/.block")["endpoints"], [{"port": 5678, "virtual": 18192, "protocol": "tcp"}])
        for filename in manifests:
            path = (ROOT / filename).parent.relative_to(ROOT)
            self.assertEqual(load(filename)["path"], "/" if path == Path(".") else f"/{path.as_posix()}")

    def test_root_has_a_stable_identity_for_dependency_exports(self):
        root = load(".block")
        identity = (root["path"] + root["image"]["name"]).encode()
        self.assertEqual(root["hash"], hashlib.md5(identity).hexdigest())

    def test_private_database_and_shared_keys(self):
        app = env(load("n8n/.block"))
        db = env(load("n8n/postgres/.block"))
        keys = load("n8n/secret/.block")
        link = load("n8n/postgres/secret/.block")
        path = (ROOT / "n8n/postgres/secret" / link["link"] / ".block").resolve(strict=True)
        self.assertEqual(path, ROOT / "n8n/secret/.block")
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
        self.assertEqual([manifest["volumes"][0]["source"] for manifest in (load("n8n/.block"), load("n8n/postgres/.block"), keys)],
                         ["n8n-state", "n8n-postgres", "n8n-credentials"])

    def test_secret_seed_does_not_rotate_existing_keys(self):
        args = load("n8n/secret/.block")["args"]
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

    def test_models_setup_and_private_workflow_endpoint(self):
        models = load("models/.block")
        app = env(load("n8n/.block"))
        link = load("n8n/models/.block")
        self.assertEqual((ROOT / "n8n/models" / link["link"]).resolve(strict=True), ROOT / "models")
        self.assertEqual(link["image"], models["image"])
        self.assertIn(link["endpoints"][0], models["endpoints"])
        self.assertEqual(models["volumes"][0]["source"], "n8n-models")
        self.assertEqual(app["STACKHUB_MODELS_URL"], "http://127.0.0.1:18193/v1")
        self.assertEqual(app["N8N_DISABLED_MODULES"], "chat-hub")
        self.assertEqual(app["STACKHUB_MODELS_NODE"], (ROOT / "config/StackHubModels.node.js").read_text())
        self.assertEqual(models["args"][2], (ROOT / "config/start-models.mjs").read_text())
        routes = base64.b64decode(env(load(".block"))["N8N_CADDYFILE"]).decode()
        self.assertEqual(routes, (ROOT / "config/Caddyfile").read_text())
        self.assertIn("forward_auth @home 127.0.0.1:18191", routes)
        self.assertIn("/settings/chat", routes)
        self.assertNotIn("18193", routes)
        workflow = load("workflows/stackhub-models.json")
        self.assertFalse(workflow["active"])
        node = workflow["nodes"][1]
        self.assertEqual(node["type"], "CUSTOM.stackHubModels")
        self.assertEqual(set(node["parameters"]), {"prompt"})
        self.assertNotIn("credentials", node)

    def test_example_workflow_is_inactive_and_requires_bearer_auth(self):
        workflow = load("workflows/openclaw-tools.json")
        self.assertFalse(workflow["active"])
        trigger = workflow["nodes"][0]
        self.assertEqual(trigger["parameters"]["authentication"], "bearerAuth")
        self.assertNotIn("credentials", trigger)


if __name__ == "__main__":
    unittest.main()
