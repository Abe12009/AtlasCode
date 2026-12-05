"""The 401 details the frontend reads as "the session is over".

frontend/src/api/client.ts clears the stored token and redirects to /login
only for a 401 whose detail is one of SESSION_401_DETAILS. Every other 401 (a
wrong password at login, change-password, delete-account) is about a
credential the user just typed and must reach the page untouched.

So these strings are a contract with the client. Renaming either one would not
break any status-code test, it would silently stop the frontend from ending
dead sessions. This file makes the rename fail here instead.
"""
from datetime import timedelta

import pytest
from httpx import AsyncClient

from app.core.security import create_access_token

# Mirrors SESSION_401_DETAILS in frontend/src/api/client.ts.
DEAD_SESSION = "Could not validate credentials"  # app.core.dependencies.get_current_user
NO_SESSION = "Not authenticated"  # OAuth2PasswordBearer, no Authorization header

PROTECTED = [("GET", "/auth/me"), ("GET", "/auth/profile"), ("GET", "/dashboard"), ("GET", "/courses")]


class TestSessionDetails:
    @pytest.mark.parametrize("method,path", PROTECTED)
    async def test_bad_token_answers_could_not_validate_credentials(self, client: AsyncClient, method, path):
        response = await client.request(method, path, headers={"Authorization": "Bearer not-a-valid-token"})
        assert response.status_code == 401
        assert response.json() == {"detail": DEAD_SESSION}

    async def test_expired_token_answers_could_not_validate_credentials(self, client: AsyncClient, test_user):
        me = await client.get("/auth/me", headers=test_user["headers"])
        expired = create_access_token({"sub": me.json()["id"]}, expires_delta=timedelta(minutes=-5))
        response = await client.get("/auth/me", headers={"Authorization": f"Bearer {expired}"})
        assert response.status_code == 401
        assert response.json() == {"detail": DEAD_SESSION}

    @pytest.mark.parametrize("method,path", PROTECTED)
    async def test_no_header_answers_not_authenticated(self, client: AsyncClient, method, path):
        response = await client.request(method, path)
        assert response.status_code == 401
        assert response.json() == {"detail": NO_SESSION}


class TestCredentialRejectionsAreNotSessionDetails:
    """The other side of the contract: a wrong password must never answer
    with a session detail, or the client would sign a valid session out."""

    async def test_wrong_password_at_login(self, client: AsyncClient, test_user):
        response = await client.post(
            "/auth/login", json={"email": test_user["data"]["email"], "password": "wrong-password"}
        )
        assert response.status_code == 401
        assert response.json()["detail"] not in (DEAD_SESSION, NO_SESSION)

    async def test_wrong_current_password_at_change_password(self, client: AsyncClient, test_user):
        response = await client.post(
            "/auth/change-password",
            headers=test_user["headers"],
            json={"current_password": "wrong-password", "new_password": "a-new-password-123"},
        )
        assert response.status_code == 401
        assert response.json()["detail"] not in (DEAD_SESSION, NO_SESSION)

    async def test_wrong_password_at_delete_account(self, client: AsyncClient, test_user):
        response = await client.request(
            "DELETE",
            "/auth/me",
            headers=test_user["headers"],
            json={"confirmation": "DELETE", "current_password": "wrong-password"},
        )
        assert response.status_code == 401
        assert response.json()["detail"] not in (DEAD_SESSION, NO_SESSION)
