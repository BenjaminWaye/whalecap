export interface Config {
  monthly_budget_microdollars: number;
  window_size_hours: number;
  deepseek_api_key: string;
  default_model: string;
  session_input_tokens: number;
  session_output_tokens: number;
  local_api_key: string;
  install_epoch: number;
}

export interface WindowRow {
  id: number;
  window_index: number;
  start_time: number;
  end_time: number;
  allocation_microdollars: number;
  used_microdollars: number;
  rollover_before: number;
  rollover_after: number;
}

export interface RequestRow {
  id?: number;
  timestamp: number;
  model: string;
  estimated_cost: number;
  actual_cost: number;
  input_tokens: number;
  output_tokens: number;
  cache_hit_tokens: number;
  cache_miss_tokens: number;
  compression_applied: number;
  compression_ratio: number;
  window_id: number;
  balance_before: number;
  balance_after: number;
  catastrophic_cap_triggered: number;
}

export interface Device {
  id?: number;
  name: string;
  token_hash: string;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: unknown[];
  name?: string;
}

export interface ChatCompletionRequest {
  model?: string;
  messages: Message[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  temperature?: number;
  max_tokens?: number;
  [key: string]: unknown;
}

export interface DeepSeekChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: string; role?: string };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  };
}
