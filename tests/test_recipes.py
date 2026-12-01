import mongomock
import pytest
from pymongo.errors import ServerSelectionTimeoutError

from app import create_app


@pytest.fixture
def collection():
    return mongomock.MongoClient().recipe_recommender.recipes


@pytest.fixture
def client(collection):
    app = create_app(collection)
    app.config["TESTING"] = True
    return app.test_client()


@pytest.fixture
def recipe():
    return {
        "title": "Test Recipe",
        "input_ingredients": ["rice"],
        "ingredients": ["rice"],
        "instructions": ["Cook rice."],
    }


def test_create_and_get_recipe(client, recipe):
    response = client.post("/api/recipes", json=recipe)
    assert response.status_code == 201
    saved = response.get_json()
    assert saved["title"] == recipe["title"]
    assert saved["input_ingredients"] == recipe["input_ingredients"]
    assert saved["ingredients"] == recipe["ingredients"]
    assert saved["instructions"] == recipe["instructions"]
    assert saved["favorite"] is False
    assert saved["created_at"].endswith("Z")
    assert response.headers["Location"] == f"/api/recipes/{saved['id']}"
    assert client.get(response.headers["Location"]).get_json() == saved


def test_list_recipes_with_pagination(client, recipe):
    ids = []
    for title in ("First", "Second", "Third"):
        response = client.post("/api/recipes", json={**recipe, "title": title})
        ids.append(response.get_json()["id"])

    first = client.get("/api/recipes?limit=2&offset=0").get_json()
    second = client.get("/api/recipes?limit=2&offset=2").get_json()
    assert [item["id"] for item in first["recipes"]] == ids[::-1][:2]
    assert first["has_more"] is True
    assert [item["id"] for item in second["recipes"]] == ids[::-1][2:]
    assert second["has_more"] is False
    assert (first["limit"], first["offset"]) == (2, 0)


def test_update_favorite_and_delete(client, recipe):
    saved = client.post("/api/recipes", json=recipe).get_json()
    url = f"/api/recipes/{saved['id']}"
    updated = client.patch(url, json={"favorite": True})
    assert updated.status_code == 200
    assert updated.get_json()["favorite"] is True
    assert client.get(url).get_json()["favorite"] is True
    deleted = client.delete(url)
    assert deleted.status_code == 204
    assert deleted.data == b""
    assert client.get(url).status_code == 404
    assert client.delete(url).status_code == 404
    assert client.patch(url, json={"favorite": False}).status_code == 404


@pytest.mark.parametrize("method", ["get", "patch", "delete"])
def test_invalid_id(client, method):
    response = getattr(client, method)("/api/recipes/not-an-id", json={"favorite": True})
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_input"


@pytest.mark.parametrize(
    "changes",
    [
        {"title": ""},
        {"title": None},
        {"input_ingredients": []},
        {"ingredients": ["  "]},
        {"instructions": "Cook rice."},
        {"favorite": True},
    ],
)
def test_invalid_recipe_fields(client, recipe, changes):
    response = client.post("/api/recipes", json={**recipe, **changes})
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_input"


def test_missing_data(client, recipe):
    del recipe["instructions"]
    response = client.post("/api/recipes", json=recipe)
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_input"


def test_invalid_json_and_content_type(client):
    response = client.post("/api/recipes", data="{", content_type="application/json")
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_json"
    response = client.post("/api/recipes", data="not json", content_type="text/plain")
    assert response.status_code == 415
    assert response.get_json()["error"]["code"] == "invalid_json"
    response = client.post("/api/recipes", json=[])
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_input"


@pytest.mark.parametrize("payload", [{}, {"favorite": 1}, {"favorite": True, "title": "New"}])
def test_invalid_patch(client, recipe, payload):
    saved = client.post("/api/recipes", json=recipe).get_json()
    response = client.patch(f"/api/recipes/{saved['id']}", json=payload)
    assert response.status_code == 400
    assert client.get(f"/api/recipes/{saved['id']}").get_json()["favorite"] is False


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "offset=-1", "offset=abc"])
def test_invalid_pagination(client, query):
    response = client.get(f"/api/recipes?{query}")
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_input"


def test_database_unavailable(client, collection, monkeypatch):
    def fail(*args, **kwargs):
        raise ServerSelectionTimeoutError("secret connection details")

    monkeypatch.setattr(collection, "find", fail)
    response = client.get("/api/recipes")
    assert response.status_code == 503
    assert response.get_json() == {
        "error": {
            "code": "database_unavailable",
            "message": "Database is unavailable. Please try again.",
        }
    }
    assert b"secret connection details" not in response.data
