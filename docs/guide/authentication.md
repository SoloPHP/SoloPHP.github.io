# Authentication

Add sign-in to the [Skeleton JSON API](/guide/getting-started) with [Solo Auth](https://solophp.github.io/Auth/). A client exchanges an email and password for a bearer token. The server can revoke that token immediately because the session lives in Redis.

| Request | What happens |
|---|---|
| `POST /login` | Check credentials and return a new token. |
| `GET /me` | Read the signed-in account from SQLite. |
| `POST /logout` | Revoke the current session and return `204 No Content`. |

Only `/me` and `/logout` require a token. The starter's existing routes, including `/tasks`, stay public. You can follow this guide without building the Notes module.

For a browser app with a session cookie, follow [Authentication with Inertia and Svelte](/guide/inertia-authentication).

## Install Auth

Use a local Skeleton project with PHP 8.4+, Composer, `pdo_sqlite`, `mbstring` and the PHP `redis` extension. The commands below also use curl and a standalone Redis 6.0+ server. If you already have a project, run just the last command from its root.

```bash
composer create-project solophp/skeleton my-app
cd my-app
composer require "solophp/auth:^1.0" "ext-redis:*"
```

The example expects a dedicated local Redis instance on `127.0.0.1:6379`. If you use Docker, you can start a disposable instance in another terminal.

```bash
docker run --rm -p 127.0.0.1:6379:6379 redis:7-alpine
```

Keep the local server on loopback. Use [HTTPS](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html#https) for real credentials and tokens. Keep them out of logs, URLs and exception traces.

## Store accounts in SQLite

Create `database/migrations/2026_12_30_000001_create_auth_users.php`. The ID stays the same when an email changes. Store the full password hash in a separate column.

```php
<?php

declare(strict_types=1);

use Doctrine\DBAL\Connection;

return static function (Connection $db): void {
    $db->executeStatement(
        'CREATE TABLE auth_users (
            id TEXT PRIMARY KEY NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1
        )'
    );
};
```

```bash
composer migrate
```

For the walkthrough, create `bin/demo-login.php`. It generates a fresh local account and writes its login JSON to standard output. Later you'll pipe that output straight to curl. No registration endpoint or shared password is needed.

```php
<?php

declare(strict_types=1);

use Doctrine\DBAL\Connection;
use Solo\Auth\Passwords;
use Solo\Dotenv\Dotenv;

$app = require __DIR__ . '/../bootstrap/app.php';

if (PHP_SAPI !== 'cli' || Dotenv::string('APP_ENV') !== 'local') {
    throw new RuntimeException('Run this only in the local demo.');
}

$id = bin2hex(random_bytes(16));
$email = $id . '@example.com';
$password = bin2hex(random_bytes(24));

$app->container->get(Connection::class)->insert('auth_users', [
    'id' => $id,
    'email' => $email,
    'password_hash' => (new Passwords())->hash($password),
]);

echo json_encode(['email' => $email, 'password' => $password], JSON_THROW_ON_ERROR);
```

## Register the services

Create `src/Modules/Auth/Unauthorized.php`. The session middleware calls this PSR-15 handler when the bearer token is missing, malformed, expired or revoked.

```php
<?php

declare(strict_types=1);

namespace App\Modules\Auth;

use App\Http\JsonResponse;
use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;

final readonly class Unauthorized implements RequestHandlerInterface
{
    public function __construct(private ResponseFactoryInterface $responses)
    {
    }

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        return JsonResponse::error($this->responses->createResponse(), 'UNAUTHENTICATED', 401)
            ->withHeader('WWW-Authenticate', 'Bearer')
            ->withHeader('Cache-Control', 'no-store');
    }
}
```

Create `src/Providers/AuthServiceProvider.php`. The two Redis adapters use separate key prefixes on one connection. Redis keeps the counters and sessions available across PHP requests. The in-memory adapters are useful for tests within one process.

```php
<?php

declare(strict_types=1);

namespace App\Providers;

use App\Modules\Auth\Unauthorized;
use Redis;
use RedisException;
use Solo\Auth\LoginAttempts;
use Solo\Auth\Passwords;
use Solo\Auth\RequestSecret;
use Solo\Auth\RequireSession;
use Solo\Auth\SessionPolicy;
use Solo\Auth\Sessions;
use Solo\Contracts\Container\WritableContainerInterface;
use Solo\Dotenv\Dotenv;
use Solo\RateLimiter\RedisRateLimiter;
use Solo\Tokens\RedisTokenStore;

final class AuthServiceProvider
{
    public function register(WritableContainerInterface $container): void
    {
        $container->set(Redis::class, static function (): Redis {
            $redis = new Redis();
            $host = Dotenv::string('AUTH_REDIS_HOST', '127.0.0.1');
            $port = Dotenv::int('AUTH_REDIS_PORT', 6379);
            if (!$redis->connect($host, $port, 2.0)) {
                throw new RedisException('Cannot connect to the session store');
            }

            return $redis;
        });

        $container->set(Passwords::class, static fn() => new Passwords());
        $container->set(RequestSecret::class, static fn() => RequestSecret::bearer());

        $container->set(LoginAttempts::class, static fn(WritableContainerInterface $c) => new LoginAttempts(
            new RedisRateLimiter($c->get(Redis::class), 'skeleton:limits:'),
            'login:',
        ));

        $container->set(Sessions::class, static fn(WritableContainerInterface $c) => new Sessions(
            new RedisTokenStore($c->get(Redis::class), 'skeleton:sessions:'),
            new SessionPolicy(idleSeconds: 1800, maxSeconds: 28800),
        ));

        $container->set(RequireSession::class, static fn(WritableContainerInterface $c) => new RequireSession(
            $c->get(Sessions::class),
            $c->get(RequestSecret::class),
            $c->get(Unauthorized::class),
        ));
    }
}
```

Add the provider to the end of the array in `config/providers.php`.

```php
return [
    HttpServiceProvider::class,
    LoggingServiceProvider::class,
    DatabaseServiceProvider::class,
    InputServiceProvider::class,
    \App\Providers\AuthServiceProvider::class, // [!code ++]
];
```

The default [login limits](https://solophp.github.io/Auth/guide/details#login-attempts) allow 10 attempts per login and client, and 100 per login across clients. The session has a 30-minute idle timeout and an eight-hour maximum lifetime. Override `AUTH_REDIS_HOST` and `AUTH_REDIS_PORT` in `.env.local` if your local server uses a different address.

## Sign in and read the session

Create `src/Modules/Auth/AuthController.php`. This example uses the DBAL connection already registered by Skeleton. If you have an account repository, use it for the three queries below.

```php
<?php

declare(strict_types=1);

namespace App\Modules\Auth;

use App\Http\JsonResponse;
use Doctrine\DBAL\Connection;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Solo\Auth\Exception\TooManyAttemptsException;
use Solo\Auth\LoginAttempts;
use Solo\Auth\Passwords;
use Solo\Auth\RequestSecret;
use Solo\Auth\Session;
use Solo\Auth\Sessions;

final readonly class AuthController
{
    public function __construct(
        private Connection $db,
        private Passwords $passwords,
        private LoginAttempts $attempts,
        private Sessions $sessions,
        private RequestSecret $reader,
        private Unauthorized $unauthorized,
    ) {
    }

    public function login(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $response = $response->withHeader('Cache-Control', 'no-store');
        $body = $request->getParsedBody();
        $email = is_array($body) ? ($body['email'] ?? null) : null;
        $password = is_array($body) ? ($body['password'] ?? null) : null;
        if (!is_string($email) || !is_string($password) || $password === '') {
            return JsonResponse::error($response, 'INVALID_INPUT', 422);
        }

        $email = mb_strtolower(trim($email), 'UTF-8');
        if (strlen($email) > 254 || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
            return JsonResponse::error($response, 'INVALID_INPUT', 422);
        }

        $client = $request->getServerParams()['REMOTE_ADDR'] ?? null;
        if (!is_string($client) || $client === '') {
            return JsonResponse::error($response, 'CLIENT_ADDRESS_UNAVAILABLE', 503);
        }

        try {
            $this->attempts->take($email, $client);
        } catch (TooManyAttemptsException $e) {
            return JsonResponse::error($response, 'TOO_MANY_ATTEMPTS', 429)
                ->withHeader('Retry-After', (string) $e->retryAfter);
        }

        $row = $this->db->fetchAssociative(
            'SELECT id, password_hash FROM auth_users WHERE email = ? AND active = 1',
            [$email],
        );
        $hash = $row['password_hash'] ?? null;
        $id = $row['id'] ?? null;
        if (!$this->passwords->verify($password, is_string($hash) ? $hash : null) || !is_string($id)) {
            return JsonResponse::error($response, 'INVALID_CREDENTIALS', 400);
        }

        $this->attempts->clear($email, $client);
        $token = $this->sessions->start($id);

        $currentHash = $this->db->fetchOne(
            'SELECT password_hash FROM auth_users WHERE id = ? AND active = 1',
            [$id],
        );
        if ($currentHash !== $hash) {
            $this->sessions->end($token);
            return JsonResponse::error($response, 'INVALID_CREDENTIALS', 400);
        }

        return JsonResponse::data($response, ['token' => $token]);
    }

    public function me(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $session = $request->getAttribute(Session::class);
        if (!$session instanceof Session) {
            return $this->unauthorized->handle($request);
        }

        $email = $this->db->fetchOne(
            'SELECT email FROM auth_users WHERE id = ? AND active = 1',
            [$session->subject],
        );
        if (!is_string($email)) {
            return $this->unauthorized->handle($request);
        }

        return JsonResponse::data($response, ['id' => $session->subject, 'email' => $email])
            ->withHeader('Cache-Control', 'no-store');
    }

    public function logout(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $token = $this->reader->from($request);
        if ($token === null) {
            return $this->unauthorized->handle($request);
        }

        $this->sessions->end($token);

        return $response->withStatus(204)->withHeader('Cache-Control', 'no-store');
    }
}
```

Three details matter when adapting this example.

- Apply the same email normalization when creating and looking up accounts. Pass the password unchanged. Behind a proxy, resolve the client address through your trusted proxy configuration.
- Count the attempt before the lookup. Calling `verify()` with a missing hash still does the password work. Unknown accounts, disabled accounts and wrong passwords get the [same response](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#authentication-responses).
- After `start()`, read the account again from the primary database. A password reset or suspension may have completed during sign-in. Revoke the new session if the credentials changed. See [issuing a session](https://solophp.github.io/Auth/guide/#issue-a-session) for the full sequence.

## Protect the routes

In `config/routes.php`, add the imports and routes marked in green. Keep any other routes you've added.

```php
use App\Http\Middleware\RequireJsonMiddleware; // [!code ++]
use App\Modules\Auth\AuthController; // [!code ++]
use App\Modules\Home\HomeController;
use App\Modules\Task\TaskRoutes;
use Solo\Auth\RequireSession; // [!code ++]
use Solo\Router\RouteCollector;

return function (RouteCollector $r): void {
    $r->get('/', HomeController::class)->name('home');

    (new TaskRoutes())->register($r);

    $r->post('/login', [AuthController::class, 'login'])->middleware(RequireJsonMiddleware::class); // [!code ++]
    $r->get('/me', [AuthController::class, 'me'])->middleware(RequireSession::class); // [!code ++]
    $r->post('/logout', [AuthController::class, 'logout'])->middleware(RequireSession::class); // [!code ++]
};
```

`RequireSession` reads the [Authorization header](https://www.rfc-editor.org/rfc/rfc6750#section-2.1), checks the session and sets the `Session::class` request attribute. The controller takes the account ID from that session. Check permissions and resource ownership separately before exposing user data on other routes.

### Handle storage failures

A Redis outage should stop the operation. In `src/Http/Middleware/ErrorMiddleware.php`, add this arm at the start of the `match (true)` expression in `render()`.

```php
$e instanceof \RedisException,
$e instanceof \Solo\RateLimiter\Exception\RateLimiterException,
$e instanceof \Solo\Tokens\Exception\TokenStoreException => JsonResponse::error(
    $response,
    'AUTH_STORE_UNAVAILABLE',
    503,
)->withHeader('Cache-Control', 'no-store'),
```

If logout returns `503`, the session may still be active. Retry revocation once the store recovers. See [Redis configuration and failures](https://solophp.github.io/Auth/guide/details#redis-configuration) before deploying.

## Try the API

Start the server in the project root.

```bash
composer serve
```

Open another terminal in the same directory. These commands create a local test account, submit its credentials and save the token in a shell variable. The response body and the authorization header travel through pipes so the token stays out of command arguments.

```bash
base=http://127.0.0.1:8000
token=$(
  php bin/demo-login.php |
    curl -fsS -H 'Content-Type: application/json' --data-binary @- "$base/login" |
    php -r 'echo json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR)["data"]["token"];'
)
```

Continue once sign-in succeeds and `token` is nonempty. Expect `401` without a token, `200` with it and `204` on logout. Reusing that token should now return `401`.

```bash
curl -si -w '\n' "$base/me"
printf 'Authorization: Bearer %s\n' "$token" |
  curl -si -w '\n' -H @- "$base/me"
printf 'Authorization: Bearer %s\n' "$token" |
  curl -si -w '\n' -H @- -X POST "$base/logout"
printf 'Authorization: Bearer %s\n' "$token" |
  curl -si -w '\n' -H @- "$base/me"
unset token
```

The successful profile response contains only the ID and email. Each run of `bin/demo-login.php` creates another row in your local SQLite database. Remove the demo script before deploying.

| Status | What to check |
|---|---|
| `400 INVALID_CREDENTIALS` | Check the email and password. The same error covers disabled accounts. |
| `401 UNAUTHENTICATED` | Sign in again and send the token in the `Authorization` header. |
| `415 UNSUPPORTED_MEDIA_TYPE` | Send JSON with `Content-Type: application/json` to `/login`. |
| `422 INVALID_INPUT` | Supply a valid email address and a nonempty password string. |
| `429 TOO_MANY_ATTEMPTS` | Wait for the number of seconds in `Retry-After`. |
| `503 AUTH_STORE_UNAVAILABLE` | Check Redis connectivity and capacity. |

## Beyond the example

- After committing a password reset, account suspension or role change, call `$sessions->endAll($userId)` and retry failed revocations. Check the current account and permissions on each protected request.
- Use deployment-specific Redis prefixes, restrict access to Redis and set `APP_DEBUG=false` in production. See the [session lifetime guide](https://solophp.github.io/Auth/guide/details#session-lifetime) for renewal and background requests.
- For browser sessions, follow the [cookie and CSRF instructions](https://solophp.github.io/Auth/guide/#issue-a-session). The API here accepts bearer tokens only.
