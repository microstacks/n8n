import hashlib
import json
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


def load(name):
    return json.loads((ROOT / name).read_text())


def env(block):
    return {entry["key"]: entry["value"] for entry in block.get("env", [])}


class N8nStack(unittest.TestCase):
    def test_stack_only_exposes_the_n8n_router(self):
        manifests = {file.relative_to(ROOT).as_posix() for file in ROOT.rglob(".block")}
        self.assertEqual(manifests, {".block", "postgres/.block"})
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

    def test_private_database_reads_same_password_without_managing_n8n_key(self):
        app = env(load(".block"))
        db = env(load("postgres/.block"))
        self.assertEqual(app["DB_POSTGRESDB_HOST"], "127.0.0.1")
        self.assertEqual(app["DB_POSTGRESDB_DATABASE"], db["POSTGRES_DB"])
        self.assertEqual(app["DB_POSTGRESDB_USER"], db["POSTGRES_USER"])
        self.assertEqual(app["DB_POSTGRESDB_PASSWORD_FILE"], db["POSTGRES_PASSWORD_FILE"])
        self.assertEqual(app["DB_POSTGRESDB_PASSWORD_FILE"], "/run/n8n-postgres/password")
        self.assertNotIn("DB_POSTGRESDB_PASSWORD", app)
        self.assertNotIn("POSTGRES_PASSWORD", db)
        self.assertNotIn("N8N_ENCRYPTION_KEY", app)
        self.assertEqual(app["N8N_EDITOR_BASE_URL"], app["WEBHOOK_URL"])
        self.assertEqual(app["N8N_EDITOR_BASE_URL"], "http://127.0.0.1:8081/")
        self.assertEqual(app["N8N_PATH"], "/")
        pg = load("postgres/.block")
        self.assertEqual(pg["endpoints"], [{"port": 5432, "protocol": "tcp"}])
        self.assertEqual(pg["volumes"], [
            {"type": "volume", "source": "n8n-postgres", "target": "/var/lib/postgresql/data"},
            {"type": "volume", "source": "n8n-db-password", "target": "/run/n8n-postgres", "readOnly": True},
        ])

    def test_editor_uses_stock_entrypoint_and_user_managed_ai(self):
        app = load(".block")
        self.assertTrue(app["image"]["name"].startswith("docker.n8n.io/n8nio/n8n@sha256:"))
        self.assertEqual((app["command"], app["args"]), (["n8n"], ["start"]))
        custom = ("N8N_INSTANCE_AI_", "N8N_SANDBOX_SERVICE_", "N8N_CUSTOM_EXTENSIONS",
                  "N8N_DISABLED_MODULES", "NODES_EXCLUDE", "STACKHUB_")
        self.assertFalse(any(key.startswith(custom) for key in env(app)))
        self.assertEqual(app["volumes"], [
            {"type": "volume", "source": "n8n-state", "target": "/home/node/.n8n"},
            {"type": "volume", "source": "n8n-db-password", "target": "/run/n8n-postgres", "readOnly": True},
        ])
        self.assertIn(app["image"]["name"], (ROOT / "scripts/prepare-postgres.sh").read_text())

    def test_example_workflow_is_inactive_and_requires_bearer_auth(self):
        workflow = load("workflows/openclaw-tools.json")
        self.assertFalse(workflow["active"])
        trigger = workflow["nodes"][0]
        self.assertEqual(trigger["parameters"]["authentication"], "bearerAuth")
        self.assertNotIn("credentials", trigger)


if __name__ == "__main__":
    unittest.main()
