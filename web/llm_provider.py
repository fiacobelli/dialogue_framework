"""LLM provider abstraction layer.

Supports multiple backends (Ollama, Groq, Azure OpenAI) with a common interface.
"""
import logging
import requests
from openai import OpenAI
from .config import OLLAMA_BASE_URL, GROQ_API_URL, LLM_ERROR_MESSAGE

logger = logging.getLogger(__name__)


class OllamaProvider:
    """Local Ollama LLM provider for development."""
    def __init__(self, model: str = "mistral:7b-instruct", base_url: str = None):
        self.model = model
        self.base_url = base_url or OLLAMA_BASE_URL

    def generate(self, messages: list, system_prompt: str = None, json_mode: bool = False, temperature: float = None) -> str:
        """Generate response from message history."""
        all_messages = []
        if system_prompt:
            all_messages.append({"role": "system", "content": system_prompt})
        all_messages.extend(messages)

        payload = {"model": self.model, "messages": all_messages, "stream": False}
        if json_mode:
            payload["format"] = "json"
        if temperature is not None:
            payload["options"] = {"temperature": temperature}
        try:
            resp = requests.post(f"{self.base_url}/api/chat", json=payload)
            resp.raise_for_status()
            return resp.json()["message"]["content"]
        except Exception:
            return LLM_ERROR_MESSAGE


class GroqProvider:
    """Groq cloud LLM provider for production."""

    def __init__(self, model: str = "openai/gpt-oss-120b", api_key: str = None, fallback_model: str = None):
        self.model = model
        self.api_key = api_key
        self.fallback_model = fallback_model if fallback_model and fallback_model != model else None

    def generate(self, messages: list, system_prompt: str = None, json_mode: bool = False, temperature: float = None) -> str:
        """Generate response from message history."""
        all_messages = []
        if system_prompt:
            all_messages.append({"role": "system", "content": system_prompt})
        all_messages.extend(messages)

        response = self._generate_with_model(self.model, all_messages, json_mode, temperature)
        if response != LLM_ERROR_MESSAGE:
            return response
        if self.fallback_model:
            logger.warning("Groq primary model %s failed; trying fallback model %s", self.model, self.fallback_model)
            return self._generate_with_model(self.fallback_model, all_messages, json_mode, temperature)
        return LLM_ERROR_MESSAGE

    def _generate_with_model(self, model: str, all_messages: list, json_mode: bool, temperature: float = None) -> str:
        payload = {"model": model, "messages": all_messages}
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        if temperature is not None:
            payload["temperature"] = temperature
        try:
            resp = requests.post(
                GROQ_API_URL,
                headers={"Authorization": f"Bearer {self.api_key}"},
                json=payload,
            )
            resp.raise_for_status()
            return resp.json()["choices"][0]["message"]["content"]
        except Exception as exc:
            logger.warning("Groq LLM call failed for model %s: %s", model, exc)
            return LLM_ERROR_MESSAGE


class AzureOpenAIProvider:
    """Azure-hosted OpenAI model using the Responses API."""

    def __init__(self, model: str, api_key: str, base_url: str, reasoning_effort: str = None):
        self.model = model
        self.reasoning_effort = reasoning_effort  # None = the model's default
        self.client = OpenAI(base_url=base_url, api_key=api_key)

    def generate(self, messages: list, system_prompt: str = None, json_mode: bool = False, temperature: float = None) -> str:
        input_messages = list(messages)
        if system_prompt:
            instructions = system_prompt
        else:
            instructions = None
        if json_mode:
            input_messages.insert(0, {'role': 'system', 'content': 'Return valid JSON.'})
        request = {'model': self.model, 'input': input_messages}
        if instructions:
            request['instructions'] = instructions
        if self.reasoning_effort:
            request['reasoning'] = {'effort': self.reasoning_effort}
        if json_mode:
            request['text'] = {'format': {'type': 'json_object'}}
        try:
            return self.client.responses.create(**request).output_text
        except Exception as exc:
            logger.warning("Azure OpenAI call failed for model %s: %s", self.model, exc)
            return LLM_ERROR_MESSAGE

    def generate_stream(self, messages, system_prompt=None, *, on_delta, json_mode=False):
        """Use the same request contract, returning only completed output text.

        Only public text deltas are forwarded. Incomplete/failed streams follow
        the interview's existing retry path; they are never treated as valid JSON.
        """
        inputs = list(messages)
        request = {'model': self.model, 'input': inputs, 'stream': True}
        if system_prompt:
            request['instructions'] = system_prompt
        if self.reasoning_effort:
            request['reasoning'] = {'effort': self.reasoning_effort}
        if json_mode:
            inputs.insert(0, {'role': 'system', 'content': 'Return valid JSON.'})
            request['text'] = {'format': {'type': 'json_object'}}
        parts = []
        try:
            with self.client.with_options(timeout=30, max_retries=0).responses.create(**request) as stream:
                for event in stream:
                    if event.type == 'response.output_text.delta':
                        parts.append(event.delta)
                        on_delta(event.delta)
                    elif event.type == 'response.completed':
                        return ''.join(parts)
                    elif event.type in {'error', 'response.failed', 'response.incomplete'}:
                        return LLM_ERROR_MESSAGE
        except Exception as exc:
            logger.warning('Azure streaming call failed for model %s: %s', self.model, type(exc).__name__)
        return LLM_ERROR_MESSAGE


def get_provider(name: str, **kwargs):
    """Factory function to get configured LLM provider."""
    providers = {"ollama": OllamaProvider, "groq": GroqProvider, "azure_openai": AzureOpenAIProvider}
    if name not in providers:
        raise ValueError(f"Unknown provider: {name}")
    return providers[name](**kwargs)
