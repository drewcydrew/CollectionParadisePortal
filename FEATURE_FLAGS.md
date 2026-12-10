# Feature flags

## Propagation Titles

Set `PROPAGATION_TITLES_ENABLED=true` in the environment for each deployment that should expose the Propagation Titles page. Set it to `false` or leave it unset for deployments where the feature should remain hidden. Only the exact lowercase string `true` enables it.

Configure the variable in the hosting platform's environment settings for each site, then restart or redeploy the application so the server reads the updated value. When disabled, the navigation entry stays hidden and direct requests to `/propagation-titles.html` return 404. Propagation-related API endpoints are not disabled by this flag.

For local testing, add the following to your local environment configuration:

```dotenv
PROPAGATION_TITLES_ENABLED=true
```

Do not commit local `.env` files or credentials.
