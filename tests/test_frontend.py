import mongomock

from app import create_app


def test_frontend_and_assets_are_served():
    app = create_app(mongomock.MongoClient().recipe_recommender.recipes)
    client = app.test_client()

    response = client.get("/")
    assert response.status_code == 200
    assert b"Generate Recipe" in response.data
    assert b"Saved Recipes" in response.data
    assert client.get("/static/app.js").status_code == 200
    assert client.get("/static/style.css").status_code == 200
