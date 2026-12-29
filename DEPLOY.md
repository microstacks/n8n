# Deploy n8n with Microstacks

A standalone, single-node Microstacks deployment of n8n with StackHub Models.
It does not install OpenClaw, Ollama, or a vector database.

```text
Caddy router
|-- models
`-- n8n
    |-- models -> /models
    |-- postgres
    |   `-- secret -> /n8n/secret
    `-- secret
```

PostgreSQL and the n8n editor each have a named state volume. Microstacks hands
the database password and n8n encryption key to the relevant containers from a
separate credentials volume. No credentials are committed to this repository.

The [README](README.md), [Sustainable Use License](LICENSE.md), and
[Enterprise License](LICENSE_EE.md) are from the upstream
[n8n 3.5.8 release](https://github.com/n8n-io/n8n/tree/98101c2431a70df6e0eadf8ea7dfc11cb8dde3cb),
which matches the pinned image in this stack.

## Deploy privately

On a Mac, deploy normally and open [n8n.microstacks.local](http://n8n.microstacks.local/).

```sh
stack deploy github.com/microstacks/n8n
```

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

Open [http://127.0.0.1:8081](http://127.0.0.1:8081). The router opens
**Models** on the first visit. Connect a model or continue without one, then
create the n8n owner account if needed. This stack uses HTTP behind
the SSH tunnel. Do not bind it to `0.0.0.0`. Inbound third-party webhooks need
a separately configured HTTPS endpoint; schedules and outbound API requests
don't need one.

## Workflows and Existing Data

Import [n8n templates](https://n8n.io/workflows/) in the editor, reconnect the
required accounts, and test before publishing. The optional
[MCP connection check](workflows/openclaw-tools.json) is inactive on import.
It requires a bearer credential before publishing and does not configure or
start an OpenClaw client.

Add the **StackHub Models** action to a workflow to use the configured model
without a separate n8n credential. See [model setup](docs/models.md).

A standalone deployment starts with fresh data. If you previously used n8n
inside Personal Assistant, export your workflows from the old n8n editor and
import them here, then reconnect credentials. Do not delete the old volumes.
To preserve the full instance, plan a separate migration of the matching
PostgreSQL backup, n8n state, and encryption key together.

Back up the n8n state, PostgreSQL, and credentials volumes together. Retain the
separate `n8n-models` volume to preserve provider connections and the default
model. Run
`python3 -m unittest discover -s tests` to check the manifests and secret
seed locally.
