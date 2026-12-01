import json

import httpx
import mongomock
import openai
import pytest

import recipe_generator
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
def provider(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.delenv("OPENAI_MODEL", raising=False)
    real_client = openai.OpenAI
    requests = []
    result = {
        "status": 200,
        "response_status": "completed",
        "text": json.dumps({
            "title": "Rice Bowl",
            "ingredients": ["1 cup rice"],
            "instructions": ["Cook rice."],
        }),
    }

    def handle(request):
        requests.append(json.loads(request.content))
        if result.get("timeout"):
            raise httpx.ReadTimeout("private details", request=request)
        if result.get("connection_error"):
            raise httpx.ConnectError("private details", request=request)
        if result["status"] != 200:
            return httpx.Response(result["status"], json={"error": {"message": "private details"}})
        return httpx.Response(200, json={
            "id": "resp_test",
            "object": "response",
            "created_at": 1,
            "model": "gpt-5.4-mini",
            "status": result["response_status"],
            "output": result.get("output", [{
                "id": "msg_test",
                "type": "message",
                "role": "assistant",
                "status": "completed",
                "content": [{"type": "output_text", "text": result["text"], "annotations": []}],
            }]),
            "parallel_tool_calls": False,
            "tool_choice": "none",
            "tools": [],
        })

    def make_client(**kwargs):
        return real_client(
            **kwargs,
            http_client=httpx.Client(transport=httpx.MockTransport(handle)),
        )

    monkeypatch.setattr(recipe_generator.openai, "OpenAI", make_client)
    return result, requests


def test_generate_returns_saveable_recipe_without_saving(client, collection, provider):
    result, requests = provider
    response = client.post("/api/generate", json={"ingredients": [" rice ", "chicken"]})
    assert response.status_code == 200
    assert response.get_json() == {
        "title": "Rice Bowl",
        "input_ingredients": ["rice", "chicken"],
        "ingredients": ["1 cup rice"],
        "instructions": ["Cook rice."],
    }
    assert collection.count_documents({}) == 0
    assert requests[0]["model"] == "gpt-5.4-mini"
    assert json.loads(requests[0]["input"]) == {"ingredients": ["rice", "chicken"]}
    assert requests[0]["text"]["format"]["strict"] is True
    saved = client.post("/api/recipes", json=response.get_json())
    assert saved.status_code == 201
    assert collection.count_documents({}) == 1


@pytest.mark.parametrize("data", [
    {}, {"ingredients": []}, {"ingredients": ["x"] * 21},
    {"ingredients": ["x" * 101]}, {"ingredients": [" "]},
    {"ingredients": [12]}, {"ingredients": "rice"},
    {"ingredients": ["rice"], "extra": True}, [],
])
def test_invalid_input_never_calls_provider(client, provider, data):
    _, requests = provider
    response = client.post("/api/generate", json=data)
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_input"
    assert requests == []


def test_invalid_json_never_calls_provider(client, provider):
    _, requests = provider
    response = client.post("/api/generate", data="{", content_type="application/json")
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_json"
    assert requests == []


def test_missing_api_key(client, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == 503
    assert response.get_json()["error"]["code"] == "ai_not_configured"


@pytest.mark.parametrize(("provider_status", "expected_status", "code"), [
    (429, 503, "ai_rate_limited"),
    (500, 503, "ai_unavailable"),
    (401, 502, "ai_provider_error"),
])
def test_provider_failure(client, provider, provider_status, expected_status, code):
    result, _ = provider
    result["status"] = provider_status
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == expected_status
    assert response.get_json()["error"]["code"] == code
    assert b"private details" not in response.data


def test_provider_timeout(client, provider):
    result, _ = provider
    result["timeout"] = True
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == 504
    assert response.get_json()["error"]["code"] == "ai_timeout"
    assert b"private details" not in response.data


def test_provider_connection_failure(client, provider):
    result, _ = provider
    result["connection_error"] = True
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == 503
    assert response.get_json()["error"]["code"] == "ai_unavailable"
    assert b"private details" not in response.data


@pytest.mark.parametrize("text", [
    "not json",
    "[]",
    "{}",
    '{"title":"Rice","ingredients":["rice"],"instructions":[]}',
    '{"title":" ","ingredients":["rice"],"instructions":["Cook."]}',
    '{"title":"Rice","ingredients":["x"],"instructions":["x"],"extra":1}',
    json.dumps({"title": "x" * 201, "ingredients": ["rice"], "instructions": ["Cook."]}),
    json.dumps({"title": "Rice", "ingredients": ["x" * 501], "instructions": ["Cook."]}),
    json.dumps({"title": "Rice", "ingredients": ["rice"], "instructions": ["Cook."] * 21}),
])
def test_malformed_provider_response(client, collection, provider, text):
    result, _ = provider
    result["text"] = text
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == 502
    assert response.get_json()["error"]["code"] == "invalid_ai_response"
    assert collection.count_documents({}) == 0


def test_incomplete_provider_response(client, provider):
    result, _ = provider
    result["response_status"] = "incomplete"
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == 502
    assert response.get_json()["error"]["code"] == "invalid_ai_response"


@pytest.mark.parametrize("output", [
    None,
    [],
    [{
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "status": "completed",
        "content": [{"type": "refusal", "refusal": "Cannot comply."}],
    }],
])
def test_missing_or_refused_output(client, provider, output):
    result, _ = provider
    result["output"] = output
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == 502
    assert response.get_json()["error"]["code"] == "invalid_ai_response"


def test_model_can_be_configured(client, provider, monkeypatch):
    _, requests = provider
    monkeypatch.setenv("OPENAI_MODEL", "custom-model")
    response = client.post("/api/generate", json={"ingredients": ["rice"]})
    assert response.status_code == 200
    assert requests[0]["model"] == "custom-model"
