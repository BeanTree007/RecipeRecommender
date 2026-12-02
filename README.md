# AI Recipe Recommender

Enter ingredients you have on hand to generate a recipe and save your favorites.

**Bitbucket repository:** https://bitbucket.org/soccerbean101/reciperecommender/src/main/

**Demo video:** https://youtu.be/e2vXJ_JO98c

## Tech stack

- Docker and Docker Compose, with Python 3.11 in the application container
- Flask 3.1.3 tested (`>=3.1,<4`), with the OpenAI API
- MongoDB 8.0 (`mongo:8.0` image; 8.0.38 tested)
- HTML, CSS, and vanilla JavaScript using `fetch` (AJAX); no frontend JS libraries
- jsdom 26.1.0 for frontend tests only

## How to run locally with Docker Compose

You need Docker Desktop (or Docker Engine with Compose), an internet connection,
and an OpenAI API key with access to the configured model and billing. Generation
uses the paid OpenAI API; charges depend on usage.

1. In a terminal, open the project directory.
2. Create a local configuration file. In PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

   On macOS or Linux, use `cp .env.example .env` instead.
3. Open `.env` locally and set `OPENAI_API_KEY` to your own key. Do not share or
   commit it. The optional `OPENAI_MODEL` defaults to `gpt-5.4-mini`.
4. Start the application:

   ```powershell
   docker compose up -d --build
   ```

5. Visit http://127.0.0.1:5000. Enter one ingredient per line and select
   **Generate Recipe**. Generation does not save automatically: select **Save
   Recipe** to keep it.

The web app is available on host port `5000` (localhost only). MongoDB uses
port `27017` inside the Compose network and is not exposed on the host.

To stop the containers, run `docker compose down`. The named MongoDB volume is
preserved, so saved recipes remain available on the next start. Do not use
`docker compose down -v` unless you intend to delete the saved recipes.

If generation reports that it is not configured, check the key in `.env` and
recreate the web container with `docker compose up -d --build`. If the service
is unavailable or rate-limited, check your OpenAI account and retry later.

## Run tests

These tests do not call the live OpenAI API. You need Python 3.11 or later and
Node.js 18 or later. From the project directory on Windows:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q
npm ci
npm test
```

On macOS or Linux, replace the two `.\.venv\Scripts\python.exe` commands with
`.venv/bin/python`.

## How it works

The browser sends ingredients to Flask using `POST /api/generate`. Flask
requests a structured recipe from OpenAI, validates it, and returns it to the
browser. Saving is a separate `POST /api/recipes` request. Flask stores saved
recipes in MongoDB; the interface can list, view, favorite, and delete them
through the REST API.

The interface shows both the supplied ingredients and the complete generated
list. The model may suggest additional ingredients, but the current data format
does not identify each additional item separately.

## Project questions

**What is cool about the project?** The most interesting part of the project is that it can take a handful of ingredients that a user already has and turn them into a complete recipe. Instead of returning a fixed recipe from a database, it generates a new one based on the ingredients provided. Users can also save recipes they like and build a personal collection over time. This makes it easy to
take a quick look around the kitchen and be able to make a dish out of whatever you have.

**What AI tools were used, and how?** The primary AI tool used was OpenAI's gpt-5.4-mini model through the Responses API endpoint (https://api.openai.com/v1/responses). The model was used to generate recipe titles, ingredient lists, and cooking instructions from a user-provided ingredient list. The prompt used by the application is stored in recipe_generator.py. I also used GitHub Copilot and VSCodePilot during development for planning, code suggestions, debugging, and test generation. All generated code and recipes were reviewed and tested before being included in the final project.

Prompt Summary:

Generate a cooking recipe using the ingredients supplied by the user.
Return:
- title
- ingredients list
- cooking instructions

Response must be structured JSON.


**What did we learn?** I learned how to integrate an AI service into a full-stack web application. This included connecting a Flask backend to the OpenAI API, validating structured AI responses, using AJAX to update the interface without page reloads, designing REST APIs, storing application data in MongoDB, and running the entire system through Docker Compose. 

**What challenges did we face, and how did we solve them?** The biggest challenge was dealing with systems that can fail outside of our control. AI responses can be malformed, external API requests can fail, and database connections can become unavailable. To address this, I added validation and error handling throughout the application and returned clear error messages to the user. I also separated recipe generation from recipe saving so that generation errors would not affect stored data. During development, mocked AI responses were used in automated tests to keep them deterministic, and the completed application was verified with a live OpenAI generation that successfully produced and saved a recipe.

## Limitations

This is a local, shared application without user accounts or authorization; it is
not ready for public deployment. AI-generated recipes can be incorrect. Check
allergens, ingredient suitability, and safe cooking temperatures independently.

## Demo sequence (2–3 minutes)

1. Show the containers running and open the application.
2. Enter ingredients and generate a recipe; point out that it is not saved yet.
3. Save it, open **Saved Recipes**, and view its details.
4. Mark it as a favorite, then remove the favorite.
5. Delete it after confirming, and show that the list updates without a reload.
6. Briefly explain the Flask API, MongoDB volume, and AI safety limitation.

