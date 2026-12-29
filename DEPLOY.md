# Deploy n8n with Microstacks

A standalone, single-node Microstacks deployment of n8n. It does not install
OpenClaw, a model server, or a vector database.

```text
Caddy router
`-- n8n
    |-- postgres
    |   `-- secret -> /secret
    `-- secret
```

PostgreSQL and the n8n editor each have a named state volume. Microstacks hands
the database password and n8n encryption key to the relevant containers from a
separate credentials volume. No credentials are committed to this repository.

The [README](README.md) and [license](LICENSE.md) are from the upstream
[n8n 3.5.8 release](https://github.com/n8n-io/n8n/tree/98101c2431a70df6e0eadf8ea7dfc11cb8dde3cb),
which matches the pinned image in this stack.

## Deploy privately

Use Microstacks 0.7.0-alpha or newer with startup secret handoff. On your Linux
host, bind the router to a loopback address. Use `127.0.0.2` if OpenClaw is
already on `127.0.0.1:80`.

```sh
sudo stack deploy github.com/microstacks/n8n 127.0.0.2
```

To deploy a local checkout instead, run `sudo stack deploy "$PWD" 127.0.0.2`
from the repository. On your computer, open a private SSH tunnel:

```sh
ssh -N -L 127.0.0.1:8081:127.0.0.2:80 USER@HOST
```

Open [http://127.0.0.1:8081](http://127.0.0.1:8081), create the n8n owner
account, and import or create your first workflow. This profile uses HTTP behind
the SSH tunnel. Do not bind it to `0.0.0.0`. Inbound third-party webhooks need
a separately configured HTTPS endpoint; schedules and outbound API requests
don't need one.

## Workflows and Existing Data

Import [n8n templates](https://n8n.io/workflows/) in the editor, reconnect the
required accounts, and test before publishing. The optional
[MCP connection check](workflows/openclaw-tools.json) is inactive on import.
It requires a bearer credential before publishing and does not configure or
start an OpenClaw client.

A standalone deployment starts with fresh data. If you previously used n8n
inside Personal Assistant, export your workflows from the old n8n editor and
import them here, then reconnect credentials. Do not delete the old volumes.
To preserve the full instance, plan a separate migration of the matching
PostgreSQL backup, n8n state, and encryption key together.

Back up all three standalone volumes together. Run
`python3 -m unittest discover -s tests` to check the manifests and secret
seed locally.
