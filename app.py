import os
from datetime import datetime, timezone

from bson import ObjectId
from flask import Flask, jsonify, request
from pymongo import DESCENDING, MongoClient, ReturnDocument
from pymongo.errors import PyMongoError
from werkzeug.exceptions import BadRequest, HTTPException, UnsupportedMediaType

import recipe_generator


class ValidationError(ValueError):
    pass


def create_app(recipes_collection=None):
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024

    if recipes_collection is None:
        client = MongoClient(
            os.environ.get("MONGO_URI", "mongodb://localhost:27017/"),
            serverSelectionTimeoutMS=2000,
            connectTimeoutMS=2000,
            socketTimeoutMS=5000,
            tz_aware=True,
        )
        database = client[os.environ.get("MONGO_DB", "recipe_recommender")]
        recipes_collection = database.recipes

    def error(code, message, status):
        return jsonify(error={"code": code, "message": message}), status

    @app.errorhandler(PyMongoError)
    def database_error(exc):
        app.logger.error("MongoDB operation failed (%s).", type(exc).__name__)
        return error("database_unavailable", "Database is unavailable. Please try again.", 503)

    @app.errorhandler(HTTPException)
    def http_error(exc):
        if isinstance(exc, (BadRequest, UnsupportedMediaType)):
            return error("invalid_json", "Send a valid JSON request body.", exc.code)
        return error("http_error", exc.name, exc.code)

    def json_object():
        data = request.get_json()
        if not isinstance(data, dict):
            raise ValidationError("Request body must be a JSON object.")
        return data

    def string_list(data, field, max_length=500):
        value = data.get(field)
        if not isinstance(value, list) or not 1 <= len(value) <= 20:
            raise ValidationError(f"{field} must contain between 1 and 20 items.")
        if any(not isinstance(item, str) or not 1 <= len(item.strip()) <= max_length for item in value):
            raise ValidationError(f"Each item in {field} must be 1 to {max_length} characters.")
        return [item.strip() for item in value]

    def recipe_title(value):
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= 200:
            raise ValidationError("title must be 1 to 200 characters.")
        return value.strip()

    def recipe_id(value):
        if not ObjectId.is_valid(value):
            raise ValidationError("Recipe ID is invalid.")
        return ObjectId(value)

    def serialize(recipe):
        created_at = recipe["created_at"]
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=timezone.utc)
        return {
            "id": str(recipe["_id"]),
            "title": recipe["title"],
            "input_ingredients": recipe["input_ingredients"],
            "ingredients": recipe["ingredients"],
            "instructions": recipe["instructions"],
            "favorite": recipe["favorite"],
            "created_at": created_at.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
        }

    @app.errorhandler(ValidationError)
    def validation_error(exc):
        return error("invalid_input", str(exc), 400)

    @app.get("/")
    def index():
        return jsonify(message="Recipe API is running.", recipes="/api/recipes")

    @app.post("/api/generate")
    def generate():
        data = json_object()
        if set(data) != {"ingredients"}:
            raise ValidationError("Provide ingredients only.")
        ingredients = string_list(data, "ingredients", max_length=100)
        try:
            generated = recipe_generator.generate_recipe(ingredients)
            if not isinstance(generated, dict) or set(generated) != {
                "title", "ingredients", "instructions"
            }:
                raise ValidationError("Invalid generated recipe fields.")
            recipe = {
                "title": recipe_title(generated["title"]),
                "input_ingredients": ingredients,
                "ingredients": string_list(generated, "ingredients"),
                "instructions": string_list(generated, "instructions"),
            }
        except ValidationError:
            app.logger.warning("Recipe generation returned invalid recipe fields.")
            return error("invalid_ai_response", "Recipe generation returned an invalid response.", 502)
        except recipe_generator.GenerationError as exc:
            app.logger.warning("Recipe generation failed (%s).", exc.code)
            return error(exc.code, exc.message, exc.status)
        return jsonify(recipe)

    @app.post("/api/recipes")
    def create_recipe():
        data = json_object()
        if set(data) != {"title", "input_ingredients", "ingredients", "instructions"}:
            raise ValidationError("Provide title, input_ingredients, ingredients, and instructions only.")
        title = recipe_title(data["title"])
        created_at = datetime.now(timezone.utc)
        created_at = created_at.replace(microsecond=created_at.microsecond // 1000 * 1000)
        recipe = {
            "title": title,
            "input_ingredients": string_list(data, "input_ingredients"),
            "ingredients": string_list(data, "ingredients"),
            "instructions": string_list(data, "instructions"),
            "favorite": False,
            "created_at": created_at,
        }
        recipe["_id"] = recipes_collection.insert_one(recipe).inserted_id
        response = jsonify(serialize(recipe))
        response.status_code = 201
        response.headers["Location"] = f"/api/recipes/{recipe['_id']}"
        return response

    @app.get("/api/recipes")
    def list_recipes():
        def page_parameter(name, default, minimum, maximum):
            raw = request.args.get(name, str(default))
            if not raw.isascii() or not raw.isdecimal() or len(raw) > 9:
                raise ValidationError(f"{name} must be an integer between {minimum} and {maximum}.")
            value = int(raw)
            if not minimum <= value <= maximum:
                raise ValidationError(f"{name} must be an integer between {minimum} and {maximum}.")
            return value

        limit = page_parameter("limit", 20, 1, 100)
        offset = page_parameter("offset", 0, 0, 1_000_000)
        cursor = recipes_collection.find().sort(
            [("created_at", DESCENDING), ("_id", DESCENDING)]
        ).skip(offset).limit(limit + 1)
        recipes = list(cursor)
        return jsonify(
            recipes=[serialize(recipe) for recipe in recipes[:limit]],
            limit=limit,
            offset=offset,
            has_more=len(recipes) > limit,
        )

    @app.get("/api/recipes/<id>")
    def get_recipe(id):
        recipe = recipes_collection.find_one({"_id": recipe_id(id)})
        if recipe is None:
            return error("not_found", "Recipe not found.", 404)
        return jsonify(serialize(recipe))

    @app.patch("/api/recipes/<id>")
    def update_recipe(id):
        object_id = recipe_id(id)
        data = json_object()
        if set(data) != {"favorite"} or not isinstance(data["favorite"], bool):
            raise ValidationError("Provide only favorite as a boolean.")
        recipe = recipes_collection.find_one_and_update(
            {"_id": object_id},
            {"$set": {"favorite": data["favorite"]}},
            return_document=ReturnDocument.AFTER,
        )
        if recipe is None:
            return error("not_found", "Recipe not found.", 404)
        return jsonify(serialize(recipe))

    @app.delete("/api/recipes/<id>")
    def delete_recipe(id):
        result = recipes_collection.delete_one({"_id": recipe_id(id)})
        if result.deleted_count == 0:
            return error("not_found", "Recipe not found.", 404)
        return "", 204

    return app


app = create_app()
