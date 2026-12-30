from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import routes

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(routes.router)


@app.exception_handler(RequestValidationError)
async def invalid(request: Request, exc: RequestValidationError):
    """Only our own sentences: never what was sent."""
    own = next((str(e['ctx']['error']) for e in exc.errors() if e['type'] == 'value_error'), None)
    return JSONResponse({'detail': own or 'Los datos de la ruta no son válidos.'}, status_code=422)


@app.get('/api/health')
def health():
    return {'ok': True}
