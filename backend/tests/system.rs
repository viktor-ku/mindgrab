mod common;
use base64::{Engine, engine::general_purpose::STANDARD};
use common::*;
use mindgrab_backend::auth::{SESSION_COOKIE, hash};
use mindgrab_backend::config::{AuthMode, Quota};
use mindgrab_state::{Color, Command, Project};
use serde_json::{Value, json};
use std::sync::atomic::Ordering;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

async fn baseline(f: &Fixture, browser: &str, id: Uuid) -> (Project, String) {
    let response = f
        .rpc("getProjectSnapshot", browser, json!({"projectId":id}))
        .await;
    assert_eq!(response.status(), 200);
    let value: Value = response.json().await.unwrap();
    assert_eq!(value["encoding"], "loro-snapshot");
    assert_eq!(value["durable"], true);
    (
        Project::from_snapshot(&STANDARD.decode(value["data"].as_str().unwrap()).unwrap()).unwrap(),
        value["revision"].as_str().unwrap().into(),
    )
}
async fn upload(f: &Fixture, browser: &str, id: Uuid, project: &Project) -> reqwest::Response {
    f.post("mergeProject", browser)
        .query(&[("projectId", id)])
        .header("content-type", "application/octet-stream")
        .body(project.snapshot().unwrap())
        .send()
        .await
        .unwrap()
}
#[tokio::test]
async fn local_sign_in_offers_several_accounts() {
    let f = Fixture::with_posthog("http://localhost:5173", AuthMode::Local, None).await;
    for (account, external_id, email) in [
        (None, "local_boba_tee", "boba.tee@mindgrab.test"),
        (Some("mochi"), "local_mochi_bun", "mochi.bun@mindgrab.test"),
        (Some("taro"), "local_taro_pie", "taro.pie@mindgrab.test"),
    ] {
        let mut request = f.post("startLogin", "");
        if let Some(account) = account {
            request = request.query(&[("account", account)]);
        }
        let started = request.send().await.unwrap();
        assert_eq!(started.status(), 303);
        let jar = cookies(started.headers());
        let location =
            reqwest::Url::parse(started.headers()["location"].to_str().unwrap()).unwrap();
        let callback = format!(
            "{}/api/auth/callback.php?{}",
            f.url,
            location.query().unwrap()
        );
        let response = f
            .client
            .get(&callback)
            .header("cookie", jar.join("; "))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 303);
        let location = response.headers()["location"].to_str().unwrap();
        assert!(!location.contains("auth_error"), "{location}");
        let jar = cookies(response.headers());
        let session = format!("{}=", f.backend.config.cookie_name(SESSION_COOKIE));
        let browser = jar
            .iter()
            .find_map(|cookie| cookie.strip_prefix(&session))
            .unwrap();
        let user: Value = f
            .rpc("getMe", browser, json!({}))
            .await
            .json()
            .await
            .unwrap();
        assert_eq!(user["external_id"], external_id);
        assert_eq!(user["email"], email);
    }
    // Only the offered accounts sign in.
    let unknown = f
        .post("startLogin", "")
        .query(&[("account", "eve")])
        .send()
        .await
        .unwrap();
    assert_eq!(unknown.status(), 400);
    f.close().await;
}
#[tokio::test]
async fn authkit_state_pkce_callback_refresh_and_logout() {
    let f = Fixture::new("http://localhost:5173").await;
    assert_eq!(f.rpc("getMe", "", json!({})).await.status(), 401);
    let started = f.post("startLogin", "").send().await.unwrap();
    assert_eq!(started.status(), 303);
    let jar = cookies(started.headers());
    assert!(jar[0].starts_with("PHPLOGINID="));
    let location = reqwest::Url::parse(started.headers()["location"].to_str().unwrap()).unwrap();
    let args: std::collections::HashMap<_, _> = location.query_pairs().into_owned().collect();
    assert_eq!(args["code_challenge_method"], "S256");
    assert!(!args.contains_key("code_verifier"));
    let callback = format!(
        "{}/api/auth/callback.php?state={}&code=alice",
        f.url, args["state"]
    );
    let invalid = f
        .client
        .get(&callback)
        .header("cookie", "PHPLOGINID=wrong")
        .send()
        .await
        .unwrap();
    assert!(
        invalid.headers()["location"]
            .to_str()
            .unwrap()
            .contains("auth_error")
    );
    let response = f
        .client
        .get(&callback)
        .header("cookie", jar.join("; "))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 303);
    let jar = cookies(response.headers());
    assert_eq!(SESSION_COOKIE, "PHPSESSID");
    let browser = jar
        .iter()
        .find_map(|cookie| cookie.strip_prefix(&format!("{SESSION_COOKIE}=")))
        .unwrap();
    let user: Value = f
        .rpc("getMe", browser, json!({}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(user["external_id"], "alice");
    let repeated = f
        .client
        .get(&callback)
        .header("cookie", jar.join("; "))
        .send()
        .await
        .unwrap();
    assert!(
        repeated.headers()["location"]
            .to_str()
            .unwrap()
            .contains("auth_error")
    );
    f.expire(browser, "alice").await;
    let (a, b) = tokio::join!(
        f.rpc("getMe", browser, json!({})),
        f.rpc("getMe", browser, json!({}))
    );
    assert_eq!(a.status(), 200);
    assert_eq!(b.status(), 200);
    assert_eq!(f.provider.refreshes.load(Ordering::SeqCst), 1);
    // A request that goes away mid-refresh still stores the replacement
    // tokens: the provider has retired the old ones by then.
    f.expire(browser, "alice").await;
    f.provider.delay.store(300, Ordering::SeqCst);
    let abandoned = f
        .post("getMe", browser)
        .json(&json!({}))
        .timeout(std::time::Duration::from_millis(100))
        .send()
        .await;
    assert!(abandoned.is_err());
    assert_eq!(f.rpc("getMe", browser, json!({})).await.status(), 200);
    assert_eq!(f.provider.refreshes.load(Ordering::SeqCst), 2);
    f.provider.delay.store(0, Ordering::SeqCst);
    // Neither the tokens from sign-in nor those from refreshes are readable
    // in the database.
    let rows: Vec<String> =
        sqlx::query_scalar("SELECT row_to_json(s)::text FROM mindgrab_loro.sealed_sessions s")
            .fetch_all(&f.backend.pool)
            .await
            .unwrap();
    assert_eq!(rows.len(), 1);
    // Every token the provider hands out starts with one of these.
    let jwt_header = signed("alice", 0).split('.').next().unwrap().to_string();
    for secret in [jwt_header.as_str(), "refresh_alice."] {
        assert!(!rows[0].contains(secret), "{} holds {secret}", rows[0]);
    }
    let expected = f
        .post("getMe", browser)
        .header("x-mindgrab-account", "999")
        .send()
        .await
        .unwrap();
    assert_eq!(expected.status(), 409);
    let logout = f.post("logout", browser).send().await.unwrap();
    assert_eq!(logout.status(), 303);
    assert!(cookies(logout.headers()).contains(&format!("{SESSION_COOKIE}=deleted")));
    assert_eq!(f.rpc("getMe", browser, json!({})).await.status(), 401);
    let browser = f.credential("alice").await;
    f.expire(&browser, "alice").await;
    f.provider.rejected.store(1, Ordering::SeqCst);
    assert_eq!(f.rpc("getMe", &browser, json!({})).await.status(), 401);
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM mindgrab_loro.sealed_sessions WHERE browser_hash=$1",
    )
    .bind(hash(&browser))
    .fetch_one(&f.backend.pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
    f.close().await;
}
#[tokio::test]
async fn stored_tokens_open_only_in_their_own_session() {
    let f = Fixture::new("http://localhost:5173").await;
    let browser = f.credential("alice").await;
    assert_eq!(f.rpc("getMe", &browser, json!({})).await.status(), 200);
    // Someone who can write to the database but has no key cannot move a
    // session's sealed tokens to a browser credential they hold.
    let stolen = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO mindgrab_loro.sealed_sessions(browser_hash,user_id,provider_session,sealed_access_token,sealed_refresh_token) SELECT $2,user_id,provider_session,sealed_access_token,sealed_refresh_token FROM mindgrab_loro.sealed_sessions WHERE browser_hash=$1").bind(hash(&browser)).bind(hash(&stolen)).execute(&f.backend.pool).await.unwrap();
    assert_eq!(f.rpc("getMe", &stolen, json!({})).await.status(), 401);
    // Nor swap the two tokens of one session.
    sqlx::query("UPDATE mindgrab_loro.sealed_sessions SET sealed_access_token=sealed_refresh_token,sealed_refresh_token=sealed_access_token WHERE browser_hash=$1").bind(hash(&browser)).execute(&f.backend.pool).await.unwrap();
    assert_eq!(f.rpc("getMe", &browser, json!({})).await.status(), 401);
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM mindgrab_loro.sealed_sessions")
        .fetch_one(&f.backend.pool)
        .await
        .unwrap();
    assert_eq!(left, 0);
    f.close().await;
}
#[tokio::test]
async fn sessions_with_plain_text_tokens_end_on_upgrade() {
    let f = Fixture::new("http://localhost:5173").await;
    let legacy = Uuid::new_v4().to_string();
    // A session as a deployment from before sealing writes it, which keeps
    // serving until this one passes its healthcheck.
    let insert_legacy = |browser: String| {
        sqlx::query("INSERT INTO mindgrab_loro.sessions(browser_hash,user_id,provider_session,access_token,refresh_token) SELECT $1,id,'session_alice',$2,'refresh_alice.old' FROM mindgrab_loro.users WHERE external_id='alice'").bind(hash(&browser)).bind(signed("alice", now() + 3600))
    };
    let sealed = f.credential("alice").await;
    insert_legacy(legacy.clone())
        .execute(&f.backend.pool)
        .await
        .unwrap();
    let legacy_count =
        || sqlx::query_scalar::<_, i64>("SELECT count(*) FROM mindgrab_loro.sessions");
    for _ in 0..2 {
        sqlx::raw_sql(include_str!("../schema.sql"))
            .execute(&f.backend.pool)
            .await
            .unwrap();
        assert_eq!(legacy_count().fetch_one(&f.backend.pool).await.unwrap(), 0);
        // The older deployment's queries still run, so it keeps working, with
        // its people signed out, until it stops.
        insert_legacy(legacy.clone())
            .execute(&f.backend.pool)
            .await
            .unwrap();
        sqlx::query("SELECT u.id,s.provider_session,s.access_token,s.refresh_token,s.refreshing_until FROM mindgrab_loro.sessions s JOIN mindgrab_loro.users u ON u.id=s.user_id WHERE s.browser_hash=$1 AND s.expires_at>now()").bind(hash(&legacy)).fetch_one(&f.backend.pool).await.unwrap();
    }
    assert_eq!(f.rpc("getMe", &legacy, json!({})).await.status(), 401);
    assert_eq!(f.rpc("getMe", &sealed, json!({})).await.status(), 200);
    f.close().await;
}
#[tokio::test]
async fn persistent_merge_concurrency_ownership_validation_deletion_and_native_commands() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let id = Uuid::new_v4();
    // Made offline on New Year's Day, registered now.
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1,"createdAt":1767225600000_i64})
        )
        .await
        .status(),
        200
    );
    let mut original = Project::new("Planning").unwrap();
    let root = original
        .apply(Command::CreateNode {
            parent: None,
            index: None,
            text: "Shared 🌲".into(),
            color: Color::BLUE,
            fill: None,
        })
        .unwrap()
        .created_node
        .unwrap();
    assert_eq!(upload(&f, &alice, id, &original).await.status(), 200);
    let (committed, revision) = baseline(&f, &alice, id).await;
    assert_eq!(revision, "1");
    assert_eq!(committed.view().unwrap(), original.view().unwrap());
    let duplicate = upload(&f, &alice, id, &original).await;
    assert_eq!(duplicate.json::<Value>().await.unwrap()["revision"], "1");
    // A different map, made apart under the same id, is not saved into it.
    let apart = Project::new("Planning").unwrap();
    let unrelated = upload(&f, &alice, id, &apart).await;
    assert_eq!(unrelated.status(), 409);
    assert_eq!(
        unrelated.json::<Value>().await.unwrap()["error"]["code"],
        "unrelated_history"
    );
    assert_eq!(baseline(&f, &alice, id).await.1, "1");
    let mut a = Project::from_snapshot(&original.snapshot().unwrap()).unwrap();
    let mut b = Project::from_snapshot(&original.snapshot().unwrap()).unwrap();
    a.apply(Command::EditText {
        id: root.clone(),
        index: 0,
        delete_count: 0,
        insert: "Alice ".into(),
    })
    .unwrap();
    b.apply(Command::EditText {
        id: root.clone(),
        index: 9,
        delete_count: 0,
        insert: " Bob".into(),
    })
    .unwrap();
    let (left, right) = tokio::join!(upload(&f, &alice, id, &a), upload(&f, &alice, id, &b));
    assert_eq!(left.status(), 200);
    assert_eq!(right.status(), 200);
    let (committed, revision) = baseline(&f, &alice, id).await;
    assert_eq!(revision, "3");
    assert_eq!(
        committed.view().unwrap().nodes[0].text,
        "Alice Shared 🌲 Bob"
    );
    let malformed = f
        .post("mergeProject", &alice)
        .query(&[("projectId", id)])
        .header("content-type", "application/octet-stream")
        .body("bad bytes")
        .send()
        .await
        .unwrap();
    assert_eq!(malformed.status(), 422);
    assert_eq!(baseline(&f, &alice, id).await.1, "3");
    assert_eq!(
        f.rpc("getProjectSnapshot", &bob, json!({"projectId":id}))
            .await
            .status(),
        404
    );
    assert_eq!(upload(&f, &bob, id, &a).await.status(), 404);
    assert_eq!(
        f.rpc(
            "createProject",
            &bob,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        409
    );
    assert_eq!(
        f.post("deleteProject", &alice)
            .header("origin", "https://evil.example")
            .json(&json!({"projectId":id}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let list: Value = f
        .rpc("listProjects", &alice, json!({"limit":100}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(list["projects"][0]["name"], "Planning");
    assert_eq!(list["projects"][0]["createdAt"], "2026-01-01T00:00:00.000Z");
    let updated_at = list["projects"][0]["updatedAt"].as_str().unwrap();
    assert!(
        updated_at.ends_with('Z') && updated_at.len() == 27,
        "{updated_at}"
    );
    let response=f.rpc("commandProject",&alice,json!({"projectId":id,"command":{"type":"createNode","parent":root,"index":null,"text":"Native Rust node","color":"teal"}})).await;
    assert_eq!(response.status(), 200);
    let (committed, _) = baseline(&f, &alice, id).await;
    assert_eq!(committed.view().unwrap().nodes[1].text, "Native Rust node");
    let restarted = mindgrab_backend::Backend::connect(f.backend.config.clone())
        .await
        .unwrap();
    let snapshot: Vec<u8> =
        sqlx::query_scalar("SELECT snapshot FROM mindgrab_loro.projects WHERE id=$1")
            .bind(id)
            .fetch_one(&restarted.pool)
            .await
            .unwrap();
    assert_eq!(
        Project::from_snapshot(&snapshot).unwrap().view().unwrap(),
        committed.view().unwrap()
    );
    restarted.pool.close().await;
    assert_eq!(
        f.rpc("deleteProject", &alice, json!({"projectId":id}))
            .await
            .status(),
        200
    );
    // Saves and reads say the map was deleted, so the account's other
    // devices delete their copies too.
    let refused = upload(&f, &alice, id, &a).await;
    assert_eq!(refused.status(), 404);
    assert_eq!(
        refused.json::<Value>().await.unwrap(),
        json!({"error":{"code":"project_deleted"}})
    );
    let refused = f
        .rpc("getProjectSnapshot", &alice, json!({"projectId":id}))
        .await;
    assert_eq!(refused.status(), 404);
    assert_eq!(
        refused.json::<Value>().await.unwrap(),
        json!({"error":{"code":"project_deleted"}})
    );
    // A map the account never had is not one it deleted.
    let refused = f
        .rpc(
            "getProjectSnapshot",
            &alice,
            json!({"projectId":Uuid::new_v4()}),
        )
        .await;
    assert_eq!(refused.status(), 404);
    assert_eq!(
        refused.json::<Value>().await.unwrap(),
        json!({"error":{"code":"project_not_found"}})
    );
    let list: Value = f
        .rpc("listProjects", &alice, json!({"limit":100}))
        .await
        .json()
        .await
        .unwrap();
    assert!(list["projects"].as_array().unwrap().is_empty());
    // A new map, such as one restored from a backup, does not take the
    // deleted map's ID: devices that missed the delete would merge into it.
    let refused = f
        .rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1,"fresh":true}),
        )
        .await;
    assert_eq!(refused.status(), 409);
    assert_eq!(
        refused.json::<Value>().await.unwrap(),
        json!({"error":{"code":"project_id_conflict"}})
    );
    // The same map, its cloud saving turned back on, does.
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    assert_eq!(upload(&f, &alice, id, &committed).await.status(), 200);
    // A fresh registration of a map the account has is the map's own.
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1,"fresh":true})
        )
        .await
        .status(),
        200
    );
    f.close().await;
}

async fn shared(f: &Fixture, token: &str) -> reqwest::Response {
    // Viewers carry no session cookie and may come from any origin.
    f.client
        .post(format!("{}/api/getSharedProject.php", f.url))
        .json(&json!({ "token": token }))
        .send()
        .await
        .unwrap()
}
async fn share(f: &Fixture, browser: &str, id: Uuid, enabled: bool) -> Value {
    let response = f
        .rpc(
            "setShareLink",
            browser,
            json!({"projectId":id,"enabled":enabled}),
        )
        .await;
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}
fn websocket(f: &Fixture, origin: &str, path: &str) -> reqwest::RequestBuilder {
    f.client
        .get(format!("{}{path}", f.url))
        .header("origin", origin)
        .header("connection", "upgrade")
        .header("upgrade", "websocket")
        .header("sec-websocket-version", "13")
        .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
}
#[derive(Debug, PartialEq)]
enum Frame {
    Text(String),
    Close(u16, String),
}
/// Server frames are never masked, and these are all short.
async fn frame(socket: &mut reqwest::Upgraded) -> Frame {
    // Longer than the socket's 20 second reconciliation timer.
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        let mut head = [0; 2];
        socket.read_exact(&mut head).await.unwrap();
        assert!(head[1] < 126, "unexpected frame length");
        let mut payload = vec![0; head[1] as usize];
        socket.read_exact(&mut payload).await.unwrap();
        match head[0] & 0x0f {
            1 => Frame::Text(String::from_utf8(payload).unwrap()),
            8 => Frame::Close(
                u16::from_be_bytes([payload[0], payload[1]]),
                String::from_utf8(payload[2..].to_vec()).unwrap(),
            ),
            opcode => panic!("unexpected opcode {opcode}"),
        }
    })
    .await
    .unwrap()
}
#[tokio::test]
async fn project_sockets_reject_foreign_origins_and_follow_commits() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let id = Uuid::new_v4();
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    let user: Value = f
        .rpc("getMe", &alice, json!({}))
        .await
        .json()
        .await
        .unwrap();
    let path = format!("/ws/project/{id}?ownerId={}", user["id"]);
    let session = format!("{}={alice}", f.backend.config.cookie_name(SESSION_COOKIE));

    let foreign = websocket(&f, "https://evil.example", &path)
        .header("cookie", &session)
        .send()
        .await
        .unwrap();
    assert_eq!(foreign.status(), 403);

    let response = websocket(&f, &f.origin, &path)
        .header("cookie", &session)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 101);
    let mut socket = response.upgrade().await.unwrap();
    assert_eq!(
        frame(&mut socket).await,
        Frame::Text(json!({"revision":"0"}).to_string())
    );
    let project = Project::new("Plan").unwrap();
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 200);
    assert_eq!(
        frame(&mut socket).await,
        Frame::Text(json!({"revision":"1"}).to_string())
    );
    f.close().await;
}

#[tokio::test]
async fn share_links_grant_anonymous_read_only_access_until_revoked() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let id = Uuid::new_v4();
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    let mut project = Project::new("Shared plan").unwrap();
    project
        .apply(Command::CreateNode {
            parent: None,
            index: None,
            text: "Idea".into(),
            color: Color::BLUE,
            fill: None,
        })
        .unwrap();
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 200);

    // Private by default.
    let link: Value = f
        .rpc("getShareLink", &alice, json!({"projectId":id}))
        .await
        .json()
        .await
        .unwrap();
    assert!(link["token"].is_null());
    // Only the owner sees or changes the link, and only from the app origin.
    for method in ["getShareLink", "setShareLink"] {
        let args = if method == "getShareLink" {
            json!({"projectId":id})
        } else {
            json!({"projectId":id,"enabled":true})
        };
        assert_eq!(f.rpc(method, &bob, args.clone()).await.status(), 404);
        assert_eq!(f.rpc(method, "", args).await.status(), 401);
    }
    assert_eq!(
        f.post("setShareLink", &alice)
            .header("origin", "https://evil.example")
            .json(&json!({"projectId":id,"enabled":true}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );

    let token = share(&f, &alice, id, true).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(token.len(), 43);
    // Enabling again keeps the one link.
    assert_eq!(share(&f, &alice, id, true).await["token"], token.as_str());
    let link: Value = f
        .rpc("getShareLink", &alice, json!({"projectId":id}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(link["token"], token.as_str());

    let response = shared(&f, &token).await;
    assert_eq!(response.status(), 200);
    let value: Value = response.json().await.unwrap();
    assert_eq!(value["name"], "Shared plan");
    assert_eq!(value["projectId"], id.to_string());
    let viewed =
        Project::from_snapshot(&STANDARD.decode(value["data"].as_str().unwrap()).unwrap()).unwrap();
    assert_eq!(viewed.view().unwrap(), project.view().unwrap());
    // The link reads; it never writes or reaches the owner's other APIs.
    assert_eq!(
        f.rpc("getProjectSnapshot", "", json!({"projectId":id}))
            .await
            .status(),
        401
    );
    for bad in ["", "short", &"x".repeat(43), &format!("{token}x")] {
        assert_eq!(shared(&f, bad).await.status(), 404, "{bad}");
    }

    // A viewer's socket needs no session and follows commits.
    let path = format!("/ws/share/{token}");
    let response = websocket(&f, &f.origin, &path).send().await.unwrap();
    assert_eq!(response.status(), 101);
    let mut socket = response.upgrade().await.unwrap();
    assert_eq!(
        frame(&mut socket).await,
        Frame::Text(json!({"revision":"1"}).to_string())
    );

    // Disabling revokes the link, closes its sockets and stops reconnects;
    // re-enabling issues a different one.
    assert!(share(&f, &alice, id, false).await["token"].is_null());
    assert_eq!(shared(&f, &token).await.status(), 404);
    assert_eq!(
        frame(&mut socket).await,
        Frame::Close(1008, "Link disabled".into())
    );
    assert_eq!(
        websocket(&f, &f.origin, &path)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let renewed = share(&f, &alice, id, true).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(renewed, token);
    assert_eq!(shared(&f, &renewed).await.status(), 200);

    // Deleting the cloud copy revokes the link, also after re-creating it.
    assert_eq!(
        f.rpc("deleteProject", &alice, json!({"projectId":id}))
            .await
            .status(),
        200
    );
    assert_eq!(shared(&f, &renewed).await.status(), 404);
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 200);
    assert_eq!(shared(&f, &renewed).await.status(), 404);
    let link: Value = f
        .rpc("getShareLink", &alice, json!({"projectId":id}))
        .await
        .json()
        .await
        .unwrap();
    assert!(link["token"].is_null());
    f.close().await;
}

async fn shared_maps(f: &Fixture, token: &str) -> reqwest::Response {
    f.client
        .post(format!("{}/api/getSharedMaps.php", f.url))
        .json(&json!({ "token": token }))
        .send()
        .await
        .unwrap()
}
/// Creates and uploads a map of `browser`'s named `name`, whose ideas link to
/// `links`.
async fn map_linking(f: &Fixture, browser: &str, name: &str, links: &[Uuid]) -> Uuid {
    let id = Uuid::new_v4();
    assert_eq!(
        f.rpc(
            "createProject",
            browser,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    let mut project = Project::new(name).unwrap();
    for link in links {
        let idea = project
            .apply(Command::CreateNode {
                parent: None,
                index: None,
                text: "Linked".into(),
                color: Color::BLUE,
                fill: None,
            })
            .unwrap()
            .created_node
            .unwrap();
        project
            .apply(Command::SetMap {
                id: idea,
                map: Some(link.to_string()),
            })
            .unwrap();
    }
    assert_eq!(upload(f, browser, id, &project).await.status(), 200);
    id
}
#[tokio::test]
async fn share_link_viewers_may_follow_only_the_owners_shared_linked_maps() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let token = |value: Value| value["token"].as_str().unwrap().to_owned();
    // Bob's map is shared, but it is not Alice's to show.
    let bobs = map_linking(&f, &bob, "Bob's map", &[]).await;
    share(&f, &bob, bobs, true).await;
    let public = map_linking(&f, &alice, "Public", &[]).await;
    let public_token = token(share(&f, &alice, public, true).await);
    let private = map_linking(&f, &alice, "Private", &[]).await;
    // Shared, but not linked: the viewer learns nothing about it.
    let unlinked = map_linking(&f, &alice, "Unlinked", &[]).await;
    share(&f, &alice, unlinked, true).await;
    let nowhere = Uuid::new_v4();
    let main = map_linking(
        &f,
        &alice,
        "Main",
        &[public, private, bobs, nowhere, public],
    )
    .await;
    let main_token = token(share(&f, &alice, main, true).await);

    let response = shared_maps(&f, &main_token).await;
    assert_eq!(response.status(), 200);
    let value: Value = response.json().await.unwrap();
    assert_eq!(
        value,
        json!({"maps":[{"projectId":public,"name":"Public","token":public_token}]})
    );
    // A map without map ideas links nothing; a bad link reads nothing.
    let value: Value = shared_maps(&f, &public_token).await.json().await.unwrap();
    assert_eq!(value, json!({"maps":[]}));
    for bad in ["", "short", &"x".repeat(43)] {
        assert_eq!(shared_maps(&f, bad).await.status(), 404, "{bad}");
    }

    // Sharing the private map lets viewers follow it; unsharing one stops it.
    let private_token = token(share(&f, &alice, private, true).await);
    share(&f, &alice, public, false).await;
    let value: Value = shared_maps(&f, &main_token).await.json().await.unwrap();
    assert_eq!(
        value,
        json!({"maps":[{"projectId":private,"name":"Private","token":private_token}]})
    );
    // Deleting a linked map hides it too, and an unshared map reads nothing.
    assert_eq!(
        f.rpc("deleteProject", &alice, json!({"projectId":private}))
            .await
            .status(),
        200
    );
    let value: Value = shared_maps(&f, &main_token).await.json().await.unwrap();
    assert_eq!(value, json!({"maps":[]}));
    share(&f, &alice, main, false).await;
    assert_eq!(shared_maps(&f, &main_token).await.status(), 404);
    f.close().await;
}

#[tokio::test]
async fn owners_list_the_share_links_of_their_maps_at_once() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let shared_map = map_linking(&f, &alice, "Shared", &[]).await;
    let link = share(&f, &alice, shared_map, true).await["token"].clone();
    let private = map_linking(&f, &alice, "Private", &[]).await;
    let bobs = map_linking(&f, &bob, "Bob's map", &[]).await;
    share(&f, &bob, bobs, true).await;
    let nowhere = Uuid::new_v4();
    let mut expected = vec![
        json!({"projectId":shared_map,"token":link}),
        json!({"projectId":private,"token":null}),
    ];
    expected.sort_by_key(|value| value["projectId"].as_str().unwrap().to_owned());
    // Only the account's own maps answer; others are left out, not refused.
    let response = f
        .rpc(
            "listShareLinks",
            &alice,
            json!({"projectIds":[shared_map, private, bobs, nowhere]}),
        )
        .await;
    assert_eq!(response.status(), 200);
    let value: Value = response.json().await.unwrap();
    assert_eq!(value, json!({ "links": expected }));
    let args = json!({"projectIds":[shared_map]});
    assert_eq!(f.rpc("listShareLinks", "", args).await.status(), 401);
    let many: Vec<Uuid> = (0..101).map(|_| Uuid::new_v4()).collect();
    assert_eq!(
        f.rpc("listShareLinks", &alice, json!({ "projectIds": many }))
            .await
            .status(),
        400
    );
    f.close().await;
}

/// Every op in a document's history and its whole state, deleted tree nodes
/// and their metadata included, as text.
fn everything(bytes: &[u8]) -> String {
    let doc = loro::LoroDoc::new();
    doc.import(bytes).unwrap();
    let history =
        serde_json::to_string(&doc.export_json_updates(&Default::default(), &doc.oplog_vv()))
            .unwrap();
    let tree = doc.get_tree("nodes");
    let metas: Vec<_> = tree
        .nodes()
        .into_iter()
        .map(|id| {
            use loro::ToJson;
            tree.get_meta(id).unwrap().get_deep_value().to_json_value()
        })
        .collect();
    format!(
        "{history}{}{}",
        loro::ToJson::to_json_value(&doc.get_deep_value()),
        Value::from(metas)
    )
}
async fn viewed(f: &Fixture, token: &str) -> (Vec<u8>, String) {
    let response = shared(f, token).await;
    assert_eq!(response.status(), 200);
    let value: Value = response.json().await.unwrap();
    (
        STANDARD.decode(value["data"].as_str().unwrap()).unwrap(),
        value["revision"].as_str().unwrap().into(),
    )
}

/// Viewers get the map as it is now, without the edit history that still
/// holds what the owner deleted. The owner keeps that history.
#[tokio::test]
async fn share_links_never_reveal_deleted_ideas_or_notes() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let id = Uuid::new_v4();
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    let mut project = Project::new("Canary draft").unwrap();
    let create = |project: &mut Project, text: &str| {
        project
            .apply(Command::CreateNode {
                parent: None,
                index: None,
                text: text.into(),
                color: Color::BLUE,
                fill: None,
            })
            .unwrap()
            .created_node
            .unwrap()
    };
    let kept = create(&mut project, "Kept");
    let secret = create(&mut project, "Canary idea");
    project
        .apply(Command::SetNote {
            id: secret.clone(),
            note: "Canary note: hunter2".into(),
        })
        .unwrap();
    project
        .apply(Command::DeleteNode {
            id: secret,
            gap: None,
        })
        .unwrap();
    project
        .apply(Command::Rename {
            name: "Plan".into(),
        })
        .unwrap();
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 200);
    let token = share(&f, &alice, id, true).await["token"]
        .as_str()
        .unwrap()
        .to_owned();

    let (bytes, revision) = viewed(&f, &token).await;
    assert_eq!(revision, "1");
    assert!(!everything(&bytes).contains("Canary"));
    assert!(!bytes.windows(6).any(|window| window == b"Canary"));
    assert_eq!(
        Project::from_snapshot(&bytes).unwrap().view().unwrap(),
        project.view().unwrap()
    );
    // The same revision is served again as it was built.
    assert_eq!(viewed(&f, &token).await, (bytes, revision));
    // The owner still has every past edit to go back to.
    let (owned, _) = baseline(&f, &alice, id).await;
    assert!(everything(&owned.snapshot().unwrap()).contains("Canary note: hunter2"));

    // Viewers follow the owner's edits.
    let response = f
        .rpc(
            "commandProject",
            &alice,
            json!({"projectId":id,"command":{"type":"setText","id":kept,"text":"Edited"}}),
        )
        .await;
    assert_eq!(response.status(), 200);
    let (owned, _) = baseline(&f, &alice, id).await;
    let (bytes, revision) = viewed(&f, &token).await;
    assert_eq!(revision, "2");
    assert!(!everything(&bytes).contains("Canary"));
    let view = Project::from_snapshot(&bytes).unwrap().view().unwrap();
    assert_eq!(view.nodes[0].text, "Edited");
    assert_eq!(view, owned.view().unwrap());

    // Viewers arriving together at a new revision share one build.
    let response = f
        .rpc(
            "commandProject",
            &alice,
            json!({"projectId":id,"command":{"type":"setText","id":kept,"text":"Together"}}),
        )
        .await;
    assert_eq!(response.status(), 200);
    let views = futures_util::future::join_all((0..8).map(|_| viewed(&f, &token))).await;
    for view in &views {
        assert_eq!(view, &views[0]);
    }
    assert_eq!(views[0].1, "3");

    // Turning the link off, or deleting the project, discards viewers' copy.
    let stored = |id: Uuid| {
        sqlx::query_scalar::<_, bool>("SELECT shared_snapshot IS NOT NULL OR shared_revision IS NOT NULL FROM mindgrab_loro.projects WHERE id=$1")
            .bind(id)
            .fetch_one(&f.backend.pool)
    };
    assert!(stored(id).await.unwrap());
    share(&f, &alice, id, false).await;
    assert!(!stored(id).await.unwrap());
    let token = share(&f, &alice, id, true).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    viewed(&f, &token).await;
    assert!(stored(id).await.unwrap());
    assert_eq!(
        f.rpc("deleteProject", &alice, json!({"projectId":id}))
            .await
            .status(),
        200
    );
    assert!(!stored(id).await.unwrap());
    f.close().await;
}

fn node(text: String) -> Command {
    Command::CreateNode {
        parent: None,
        index: None,
        text,
        color: Color::BLUE,
        fill: None,
    }
}
/// A map whose snapshot is over 2 MiB, with the snapshot.
fn large() -> (Project, Vec<u8>) {
    let mut project = Project::new("Large").unwrap();
    for n in 0..48 {
        let text = (0..6_000).map(|i| format!("{n}-{i} ")).collect();
        project.apply(node(text)).unwrap();
    }
    let snapshot = project.snapshot().unwrap();
    assert!(snapshot.len() > 2 * 1024 * 1024, "{}", snapshot.len());
    (project, snapshot)
}

/// Merges compute without a pool connection or a row lock, so one account's
/// burst of merges on a large map cannot keep other accounts from the database.
#[tokio::test]
async fn concurrent_large_merges_leave_other_accounts_responsive() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let id = Uuid::new_v4();
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    let (project, snapshot) = large();
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 200);
    // Each device sends only its own edit, as the webapp does after a first save.
    let version = project.version();
    let edits: Vec<Vec<u8>> = (0..32)
        .map(|n| {
            let mut device = Project::from_snapshot(&snapshot).unwrap();
            device.apply(node(format!("Edit {n}"))).unwrap();
            device.updates_since(&version).unwrap()
        })
        .collect();
    let merging = std::sync::atomic::AtomicBool::new(true);
    let merges = async {
        let statuses = futures_util::future::join_all(edits.into_iter().map(|edit| async {
            f.post("mergeProject", &alice)
                .query(&[("projectId", id)])
                .header("content-type", "application/octet-stream")
                .body(edit)
                .send()
                .await
                .unwrap()
                .status()
                .as_u16()
        }))
        .await;
        merging.store(false, Ordering::SeqCst);
        statuses
    };
    let others = async {
        let mut calls = 0;
        while merging.load(Ordering::SeqCst) {
            let started = std::time::Instant::now();
            let response = f.rpc("listProjects", &bob, json!({"limit":100})).await;
            assert_eq!(response.status(), 200);
            assert!(
                started.elapsed() < std::time::Duration::from_secs(2),
                "listProjects took {:?} during merges",
                started.elapsed()
            );
            calls += 1;
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        calls
    };
    let (statuses, calls) = tokio::join!(merges, others);
    assert!(calls > 1, "{calls}");
    // Merges over the account's limit are refused, never left holding a connection.
    assert!(
        statuses.iter().all(|status| [200, 429].contains(status)),
        "{statuses:?}"
    );
    let merged: Vec<usize> = (0..32).filter(|n| statuses[*n] == 200).collect();
    assert!(!merged.is_empty());
    let (committed, revision) = baseline(&f, &alice, id).await;
    assert_eq!(revision, (1 + merged.len()).to_string());
    let texts: Vec<String> = committed
        .view()
        .unwrap()
        .nodes
        .into_iter()
        .map(|node| node.text)
        .collect();
    for n in 0..32 {
        assert_eq!(
            texts.contains(&format!("Edit {n}")),
            merged.contains(&n),
            "Edit {n}"
        );
    }
    f.close().await;
}

const MIB: usize = 1024 * 1024;
/// One request and its answer, with the bytes each body took on the wire.
struct Exchange {
    sent: usize,
    status: u16,
    received: Vec<u8>,
}
impl Exchange {
    async fn new(request: reqwest::RequestBuilder, kind: &str, body: Vec<u8>) -> Self {
        let sent = body.len();
        let response = request
            .header("content-type", kind)
            .body(body)
            .send()
            .await
            .unwrap();
        Self {
            sent,
            status: response.status().as_u16(),
            received: response.bytes().await.unwrap().to_vec(),
        }
    }
    /// The answer of a request that succeeded.
    fn json(&self) -> Value {
        assert_eq!(self.status, 200);
        serde_json::from_slice(&self.received).unwrap()
    }
}
async fn call(f: &Fixture, method: &str, browser: &str, args: Value) -> Exchange {
    Exchange::new(
        f.post(method, browser),
        "application/json",
        serde_json::to_vec(&args).unwrap(),
    )
    .await
}
async fn save(f: &Fixture, browser: &str, id: Uuid, body: Vec<u8>) -> Exchange {
    let request = f.post("mergeProject", browser).query(&[("projectId", id)]);
    Exchange::new(request, "application/octet-stream", body).await
}

/// Saving and polling a large map moves only what changed; the whole map goes
/// only to a client that holds none of it.
#[tokio::test]
async fn saves_and_reads_of_a_large_map_carry_only_what_changed() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let id = Uuid::new_v4();
    let create = || {
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1}),
        )
    };
    assert_eq!(create().await.status(), 200);
    let (project, snapshot) = large();
    let stored = async || {
        sqlx::query_scalar::<_, Vec<u8>>("SELECT snapshot FROM mindgrab_loro.projects WHERE id=$1")
            .bind(id)
            .fetch_one(&f.backend.pool)
            .await
            .unwrap()
    };
    let read = async |args: Value| {
        let mut body = json!({"projectId":id});
        body.as_object_mut()
            .unwrap()
            .extend(args.as_object().unwrap().clone());
        call(&f, "getProjectSnapshot", &alice, body).await
    };
    // Another account learns nothing of the map, whatever it says it holds.
    let foreign = async |args: Value| {
        let mut body = json!({"projectId":id});
        body.as_object_mut()
            .unwrap()
            .extend(args.as_object().unwrap().clone());
        let refused = call(&f, "getProjectSnapshot", &bob, body).await;
        assert_eq!(refused.status, 404, "{args}");
        assert_eq!(
            serde_json::from_slice::<Value>(&refused.received).unwrap(),
            json!({"error":{"code":"project_not_found"}}),
            "{args}"
        );
    };
    // Not while the map is registered and holds no snapshot yet.
    foreign(json!({"since":""})).await;

    // The first save sends the whole map and gets a receipt back, not the map.
    let first = save(&f, &alice, id, snapshot.clone()).await;
    assert!(first.received.len() < 1024, "{}", first.received.len());
    let head = project.head().unwrap();
    assert_eq!(
        first.json(),
        json!({"projectId":id,"encoding":"loro-update","data":"","head":head,"revision":"1","durable":true})
    );

    let listing = call(&f, "listProjects", &alice, json!({"limit":100})).await;
    assert!(listing.received.len() < 1024, "{}", listing.received.len());
    assert_eq!(listing.json()["projects"][0]["revision"], "1");
    let recent = call(&f, "listProjects", &alice, json!({"recent":true})).await;
    assert_eq!(recent.json()["projects"][0]["revision"], "1");

    // An idle poll of an unchanged map carries no document bytes.
    let idle = read(json!({"revision":"1","since":head})).await;
    assert!(idle.received.len() < 512, "{}", idle.received.len());
    assert_eq!(
        idle.json(),
        json!({"projectId":id,"encoding":"loro-update","data":"","revision":"1","durable":true})
    );
    // Nor does one from a client that holds the map but no revision for it.
    let held = read(json!({"since":head})).await;
    assert!(held.received.len() < 512, "{}", held.received.len());
    assert_eq!(
        held.json(),
        json!({"projectId":id,"encoding":"loro-update","data":"","head":head,"revision":"1","durable":true})
    );
    // Naming the revision the map is at tells another account nothing either.
    foreign(json!({"revision":"1","since":head})).await;

    // One typed character goes up as that change and comes back as a receipt.
    let mut device = Project::from_snapshot(&snapshot).unwrap();
    let idea = device.view().unwrap().nodes[0].id.clone();
    device
        .apply(Command::EditText {
            id: idea,
            index: 0,
            delete_count: 0,
            insert: "x".into(),
        })
        .unwrap();
    let edit = device.updates_since(&project.version()).unwrap();
    let edited = device.head().unwrap();
    assert_ne!(edited, head);
    let second = save(&f, &alice, id, edit.clone()).await;
    assert!(second.sent < 2 * 1024, "{}", second.sent);
    assert!(second.received.len() < 1024, "{}", second.received.len());
    assert_eq!(
        second.json(),
        json!({"projectId":id,"encoding":"loro-update","data":"","head":edited,"revision":"2","durable":true})
    );
    // The whole save, with the read before it, stays small both ways.
    assert!(idle.sent + second.sent < 4 * 1024);
    assert!(idle.received.len() + second.received.len() < 4 * 1024);

    // Another device at the earlier version gets that one change.
    let behind = read(json!({"revision":"1","since":head})).await;
    assert!(
        behind.received.len() < 2 * 1024,
        "{}",
        behind.received.len()
    );
    let value = behind.json();
    assert_eq!(value["encoding"], "loro-update");
    assert_eq!(value["head"], edited.as_str());
    assert_eq!(value["revision"], "2");
    let mut replica = Project::from_snapshot(&snapshot).unwrap();
    replica
        .merge(&STANDARD.decode(value["data"].as_str().unwrap()).unwrap())
        .unwrap();
    assert_eq!(replica.view().unwrap(), device.view().unwrap());
    assert_eq!(replica.head().unwrap(), edited);

    // A client that holds nothing of the cloud copy gets the complete map. A
    // head that is malformed or too long counts as holding nothing; it is
    // never an error.
    let mut elsewhere = Project::from_snapshot(&snapshot).unwrap();
    elsewhere.apply(node("Never saved".into())).unwrap();
    let long = vec![head.as_str(); 4096 / head.len() + 1].join(",");
    assert!(
        long.len() > 4096 && long.len() < 12 * 1024,
        "{}",
        long.len()
    );
    let saved = stored().await;
    for since in ["", &elsewhere.head().unwrap(), "not a head", "-1@5", &long] {
        let everything = read(json!({"since":since})).await;
        assert_eq!(everything.status, 200, "{since}");
        assert!(everything.received.len() > 2 * MIB, "{since}");
        let value = everything.json();
        assert_eq!(value["encoding"], "loro-snapshot", "{since}");
        assert_eq!(value["head"], edited.as_str(), "{since}");
        assert_eq!(value["revision"], "2", "{since}");
        assert!(
            STANDARD.decode(value["data"].as_str().unwrap()).unwrap() == saved,
            "{since}"
        );
    }
    // Only a string says what a client holds.
    for args in [
        json!({"revision":1,"since":head}),
        json!({"revision":"1","since":5}),
        json!({"revision":null}),
        json!({"since":null}),
        json!({"since":head,"version":"1"}),
    ] {
        let refused = read(args.clone()).await;
        assert_eq!(refused.status, 400, "{args}");
        assert_eq!(
            serde_json::from_slice::<Value>(&refused.received).unwrap(),
            json!({"error":{"code":"invalid_request"}})
        );
    }

    // A read that names nothing holds nothing, and gets the whole map.
    let plain = read(json!({})).await;
    assert!(plain.received.len() > 2 * MIB);
    let value = plain.json();
    assert_eq!(value["encoding"], "loro-snapshot");
    assert_eq!(value["head"], edited.as_str());
    assert!(STANDARD.decode(value["data"].as_str().unwrap()).unwrap() == saved);
    // A merge that changes nothing keeps the revision.
    let repeated = save(&f, &alice, id, edit).await;
    assert_eq!(repeated.json(), second.json());

    // A native command is answered with a receipt too.
    let command = json!({"projectId":id,"command":{"type":"createNode","parent":null,"index":null,"text":"Native","color":"teal"}});
    let commanded = call(&f, "commandProject", &alice, command).await;
    assert!(
        commanded.received.len() < 1024,
        "{}",
        commanded.received.len()
    );
    let value = commanded.json();
    assert_eq!(value["encoding"], "loro-update");
    assert_eq!(value["data"], "");
    assert_eq!(value["revision"], "3");
    let commanded = Project::from_snapshot(&stored().await).unwrap();
    assert_eq!(value["head"], commanded.head().unwrap().as_str());
    assert_eq!(
        commanded.view().unwrap().nodes.last().unwrap().text,
        "Native"
    );

    // A cloud copy deleted and created again holds nothing: a client that
    // remembers the old one is told so, and then sends its map.
    let remembered = json!({"revision":"3","since":commanded.head().unwrap()});
    assert_eq!(
        f.rpc("deleteProject", &alice, json!({"projectId":id}))
            .await
            .status(),
        200
    );
    assert_eq!(read(remembered.clone()).await.status, 404);
    assert_eq!(create().await.status(), 200);
    let emptied = read(remembered).await;
    assert_eq!(
        emptied.json(),
        json!({"projectId":id,"encoding":"loro-snapshot","data":"","revision":"4","durable":true})
    );
    f.close().await;
}

/// Only a snapshot upload may be large, and only from a signed-in account: every
/// other body the server agrees to hold is a few identifiers. Each request sends
/// a KiB of its body and then stalls, so an answer proves the server did not
/// wait for the rest.
#[tokio::test]
async fn a_body_is_read_only_after_the_session_and_up_to_its_methods_limit() {
    let f = Fixture::new("http://localhost:5173").await;
    let megabyte = 1024 * 1024;
    let mut health = stalled(&f.url, "POST /api/getHealth.php HTTP/1.1", megabyte).await;
    assert_eq!(status(&mut health, 5).await, 413);
    let mut stranger = stalled(
        &f.url,
        &format!(
            "POST /api/mergeProject.php?projectId={} HTTP/1.1\r\norigin: {}\r\ncontent-type: application/octet-stream",
            Uuid::new_v4(),
            f.origin
        ),
        mindgrab_state::MAX_SNAPSHOT_BYTES,
    )
    .await;
    assert_eq!(status(&mut stranger, 5).await, 401);
    let alice = f.credential("alice").await;
    let cookie = format!(
        "cookie: {}={alice}",
        f.backend.config.cookie_name(SESSION_COOKIE)
    );
    let mut oversized = stalled(
        &f.url,
        &format!("POST /api/listProjects.php HTTP/1.1\r\n{cookie}"),
        megabyte,
    )
    .await;
    assert_eq!(status(&mut oversized, 5).await, 413);
    // A body within the limit has a few seconds to arrive, not as long as the
    // client likes.
    let mut slow = stalled(
        &f.url,
        &format!("POST /api/listProjects.php HTTP/1.1\r\n{cookie}"),
        2048,
    )
    .await;
    assert_eq!(status(&mut slow, 15).await, 408);
    f.close().await;
}

async fn preferences(f: &Fixture, browser: &str) -> Value {
    let response = f.rpc("listPreferences", browser, json!({})).await;
    assert_eq!(response.status(), 200);
    response.json::<Value>().await.unwrap()["preferences"].clone()
}

#[tokio::test]
async fn preferences_belong_to_their_account_and_reach_shared_maps() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let id = Uuid::new_v4();
    // A map preference needs no cloud copy of its map.
    let local = Uuid::new_v4();
    assert_eq!(preferences(&f, &alice).await, json!([]));
    let saved = f
        .rpc(
            "setPreferences",
            &alice,
            json!({"set":[
                {"scope":"global","projectId":null,"name":"linkStyle","value":"square"},
                {"scope":"global","projectId":null,"name":"quickColors","value":["slate","sky-400"]},
                {"scope":"map","projectId":id,"name":"linkStyle","value":"freeform"},
                {"scope":"map","projectId":local,"name":"newIdeaColor","value":"lime-200"},
                {"scope":"global","projectId":null,"name":"theme","value":"dark"},
            ]}),
        )
        .await;
    assert_eq!(saved.status(), 200);
    assert_eq!(
        preferences(&f, &alice).await,
        json!([
            {"scope":"global","projectId":null,"name":"linkStyle","value":"square"},
            {"scope":"global","projectId":null,"name":"quickColors","value":["slate","sky-400"]},
            {"scope":"map","projectId":id.to_string(),"name":"linkStyle","value":"freeform"},
            {"scope":"map","projectId":local.to_string(),"name":"newIdeaColor","value":"lime-200"},
            {"scope":"global","projectId":null,"name":"theme","value":"dark"},
        ])
    );
    // Setting again replaces the value; clearing removes the row.
    assert_eq!(
        f.rpc(
            "setPreferences",
            &alice,
            json!({
                "set":[{"scope":"global","projectId":null,"name":"linkStyle","value":"rounded"}],
                "clear":[{"scope":"map","projectId":local,"name":"newIdeaColor"}],
            }),
        )
        .await
        .status(),
        200
    );
    let listed = preferences(&f, &alice).await;
    assert_eq!(listed.as_array().unwrap().len(), 4);
    assert_eq!(listed[0]["value"], "rounded");
    // Another account sees none of them.
    assert_eq!(preferences(&f, &bob).await, json!([]));

    // Bad values, names, scopes and maps are refused, and nothing of a
    // refused request is kept.
    for set in [
        json!({"scope":"global","projectId":null,"name":"linkStyle","value":"zigzag"}),
        json!({"scope":"global","projectId":null,"name":"quickColors","value":["slate","slate"]}),
        json!({"scope":"global","projectId":null,"name":"newIdeaColor","value":"teal"}),
        json!({"scope":"global","projectId":null,"name":"fontSize","value":12}),
        json!({"scope":"global","projectId":null,"name":"theme","value":"sepia"}),
        // The theme is the person's, never one map's.
        json!({"scope":"map","projectId":id,"name":"theme","value":"light"}),
        json!({"scope":"folder","projectId":null,"name":"linkStyle","value":"square"}),
        json!({"scope":"global","projectId":id,"name":"linkStyle","value":"square"}),
        json!({"scope":"map","projectId":null,"name":"linkStyle","value":"square"}),
        json!({"scope":"map","projectId":"not-a-uuid","name":"linkStyle","value":"square"}),
    ] {
        let response = f
            .rpc(
                "setPreferences",
                &alice,
                json!({"set":[
                    {"scope":"global","projectId":null,"name":"linkStyle","value":"freeform"},
                    set,
                ]}),
            )
            .await;
        assert_eq!(response.status(), 400, "{set}");
    }
    assert_eq!(preferences(&f, &alice).await, listed);
    // Only a session may read them, and only the app's origin may change them.
    assert_eq!(f.rpc("listPreferences", "", json!({})).await.status(), 401);
    assert_eq!(
        f.post("setPreferences", &alice)
            .header("origin", "https://evil.example")
            .json(&json!({"set":[]}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );

    // A shared map draws its lines as its owner chose for it.
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    let project = Project::new("Shared look").unwrap();
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 200);
    let token = share(&f, &alice, id, true).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let style =
        async || shared(&f, &token).await.json::<Value>().await.unwrap()["linkStyle"].clone();
    assert_eq!(style().await, "freeform");
    // Without a value of its own, the map follows the owner's global one.
    f.rpc(
        "setPreferences",
        &alice,
        json!({"clear":[{"scope":"map","projectId":id,"name":"linkStyle"}]}),
    )
    .await;
    assert_eq!(style().await, "rounded");
    f.rpc(
        "setPreferences",
        &alice,
        json!({"set":[{"scope":"global","projectId":null,"name":"linkStyle","value":"square"}]}),
    )
    .await;
    assert_eq!(style().await, "square");
    // Another account's choices never reach it.
    f.rpc(
        "setPreferences",
        &bob,
        json!({"set":[{"scope":"map","projectId":id,"name":"linkStyle","value":"freeform"}]}),
    )
    .await;
    assert_eq!(style().await, "square");
    f.close().await;
}

#[tokio::test]
async fn maps_kept_out_of_the_cloud_are_not_stored_there() {
    let f = Fixture::new("http://localhost:5173").await;
    let alice = f.credential("alice").await;
    let id = Uuid::new_v4();
    assert_eq!(
        f.rpc(
            "createProject",
            &alice,
            json!({"projectId":id,"schemaVersion":1})
        )
        .await
        .status(),
        200
    );
    let project = Project::new("Kept here").unwrap();
    let set = async |rows: Value| {
        assert_eq!(
            f.rpc("setPreferences", &alice, json!({ "set": rows }))
                .await
                .status(),
            200
        );
    };
    // Off for all maps: no map without a value of its own is stored.
    set(json!([{"scope":"global","projectId":null,"name":"saveInCloud","value":false}])).await;
    let refused = upload(&f, &alice, id, &project).await;
    assert_eq!(refused.status(), 422);
    assert_eq!(
        refused.json::<Value>().await.unwrap()["error"]["code"],
        "cloud_disabled"
    );
    // A map that keeps itself in the cloud is.
    set(json!([{"scope":"map","projectId":id,"name":"saveInCloud","value":true}])).await;
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 200);
    // And one turned off itself is not, whatever all maps do.
    set(json!([
        {"scope":"global","projectId":null,"name":"saveInCloud","value":true},
        {"scope":"map","projectId":id,"name":"saveInCloud","value":false},
    ]))
    .await;
    assert_eq!(upload(&f, &alice, id, &project).await.status(), 422);
    // Consent is the person's, never one map's.
    assert_eq!(
        f.rpc(
            "setPreferences",
            &alice,
            json!({"set":[{"scope":"map","projectId":id,"name":"analyticsConsent","value":"granted"}]}),
        )
        .await
        .status(),
        400
    );
    f.close().await;
}

async fn create(f: &Fixture, browser: &str, id: Uuid) -> reqwest::Response {
    f.rpc(
        "createProject",
        browser,
        json!({"projectId":id,"schemaVersion":1}),
    )
    .await
}
async fn assert_refused(response: reqwest::Response, code: &str) {
    assert_eq!(response.status(), 422);
    assert_eq!(
        response.json::<Value>().await.unwrap()["error"]["code"],
        code
    );
}
async fn assert_over_quota(response: reqwest::Response) {
    assert_refused(response, "quota_exceeded").await;
}
async fn rows(f: &Fixture, id: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM mindgrab_loro.projects WHERE id=$1")
        .bind(id)
        .fetch_one(&f.backend.pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn an_account_keeps_at_most_its_quota_of_maps_and_ids() {
    let f = Fixture::with_quota(
        "http://localhost:5173",
        Quota {
            projects: 2,
            ids: 3,
            bytes: i64::MAX,
        },
    )
    .await;
    let alice = f.credential("alice").await;
    let bob = f.credential("bob").await;
    let [a, b, c, d] = std::array::from_fn(|_| Uuid::new_v4());
    assert_eq!(create(&f, &alice, a).await.status(), 200);
    assert_eq!(create(&f, &alice, b).await.status(), 200);
    // A third map is refused, and nothing is kept of it.
    assert_over_quota(create(&f, &alice, c).await).await;
    assert_eq!(rows(&f, c).await, 0);
    // Registering a map the account already stores is not a new one.
    assert_eq!(create(&f, &alice, a).await.status(), 200);
    // Each account has its own quota.
    assert_eq!(create(&f, &bob, Uuid::new_v4()).await.status(), 200);
    // Deleting a map makes room for another.
    let delete = async |id: Uuid| {
        assert_eq!(
            f.rpc("deleteProject", &alice, json!({ "projectId": id }))
                .await
                .status(),
            200
        );
    };
    delete(a).await;
    assert_eq!(create(&f, &alice, c).await.status(), 200);
    // A deleted map keeps its ID reserved, and the reservation counts. That
    // cap is told apart: deleting more maps would not free an ID.
    delete(b).await;
    assert_refused(create(&f, &alice, d).await, "id_quota_exceeded").await;
    assert_eq!(rows(&f, d).await, 0);
    // Restoring a deleted map takes no new ID, but it is a map again.
    assert_eq!(create(&f, &alice, a).await.status(), 200);
    assert_over_quota(create(&f, &alice, b).await).await;
    let deleted: bool =
        sqlx::query_scalar("SELECT deleted FROM mindgrab_loro.projects WHERE id=$1")
            .bind(b)
            .fetch_one(&f.backend.pool)
            .await
            .unwrap();
    assert!(deleted);
    f.close().await;
}

#[tokio::test]
async fn maps_created_together_cannot_pass_the_quota() {
    let f = Fixture::with_quota(
        "http://localhost:5173",
        Quota {
            projects: 1,
            ..Quota::default()
        },
    )
    .await;
    let alice = f.credential("alice").await;
    let statuses = futures_util::future::join_all(
        (0..8).map(|_| async { create(&f, &alice, Uuid::new_v4()).await.status() }),
    )
    .await;
    assert_eq!(statuses.iter().filter(|status| **status == 200).count(), 1);
    assert_eq!(statuses.iter().filter(|status| **status == 422).count(), 7);
    let stored: i64 = sqlx::query_scalar("SELECT count(*) FROM mindgrab_loro.projects")
        .fetch_one(&f.backend.pool)
        .await
        .unwrap();
    assert_eq!(stored, 1);
    f.close().await;
}

#[tokio::test]
async fn an_account_stores_at_most_its_quota_of_bytes() {
    let large = |name: &str| {
        let mut project = Project::new(name).unwrap();
        let text = (0..6_000).map(|i| format!("{name}-{i} ")).collect();
        project
            .apply(Command::CreateNode {
                parent: None,
                index: None,
                text,
                color: Color::BLUE,
                fill: None,
            })
            .unwrap();
        project
    };
    let (x, y) = (large("X"), large("Y"));
    let size = x.snapshot().unwrap().len() as i64;
    // Room for one of these maps, not two.
    let f = Fixture::with_quota(
        "http://localhost:5173",
        Quota {
            bytes: size * 3 / 2,
            ..Quota::default()
        },
    )
    .await;
    let alice = f.credential("alice").await;
    let (xid, yid) = (Uuid::new_v4(), Uuid::new_v4());
    assert_eq!(create(&f, &alice, xid).await.status(), 200);
    assert_eq!(create(&f, &alice, yid).await.status(), 200);
    let measured = async |id: Uuid| -> (i64, Option<i32>, i64) {
        sqlx::query_as("SELECT snapshot_bytes,octet_length(snapshot),revision FROM mindgrab_loro.projects WHERE id=$1").bind(id).fetch_one(&f.backend.pool).await.unwrap()
    };
    assert_eq!(upload(&f, &alice, xid, &x).await.status(), 200);
    let (bytes, length, _) = measured(xid).await;
    assert_eq!(Some(bytes as i32), length);
    // The second map does not fit, and none of it is stored.
    assert_over_quota(upload(&f, &alice, yid, &y).await).await;
    assert_eq!(measured(yid).await, (0, None, 0));
    // A small edit still fits beside the first map.
    let (stored, _) = baseline(&f, &alice, xid).await;
    let kept = stored.view().unwrap().nodes[0].id.clone();
    let response = f
        .rpc(
            "commandProject",
            &alice,
            json!({"projectId":xid,"command":{"type":"setText","id":kept,"text":"Edited"}}),
        )
        .await;
    assert_eq!(response.status(), 200);
    // Deleting the first map frees its bytes.
    assert_eq!(
        f.rpc("deleteProject", &alice, json!({ "projectId": xid }))
            .await
            .status(),
        200
    );
    assert_eq!(measured(xid).await.0, 0);
    assert_eq!(upload(&f, &alice, yid, &y).await.status(), 200);
    // The database measures every write, also one that does not mention the
    // size, as the backend before it did.
    sqlx::query("UPDATE mindgrab_loro.projects SET snapshot=NULL,deleted=true WHERE id=$1")
        .bind(xid)
        .execute(&f.backend.pool)
        .await
        .unwrap();
    sqlx::query("UPDATE mindgrab_loro.projects SET snapshot=$2,deleted=false WHERE id=$1")
        .bind(xid)
        .bind(x.snapshot().unwrap())
        .execute(&f.backend.pool)
        .await
        .unwrap();
    let (bytes, length, _) = measured(xid).await;
    assert_eq!(Some(bytes as i32), length);
    // Rows stored before sizes were kept are measured when the schema is installed.
    sqlx::raw_sql("ALTER TABLE mindgrab_loro.projects DISABLE TRIGGER measure_snapshot; UPDATE mindgrab_loro.projects SET snapshot_bytes=0; ALTER TABLE mindgrab_loro.projects ENABLE TRIGGER measure_snapshot")
        .execute(&f.backend.pool)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../schema.sql"))
        .execute(&f.backend.pool)
        .await
        .unwrap();
    let (bytes, length, _) = measured(yid).await;
    assert_eq!(Some(bytes as i32), length);
    f.close().await;
}
