// Generated from the Supabase database (Supabase MCP `generate_typescript_types`).
// Regenerate after every migration instead of editing by hand.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      conversation_items: {
        Row: {
          by_support: boolean
          client_id: string
          conversation_id: string
          created_at: string
          data: Json
          id: string
          position: number
          type: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          by_support?: boolean
          client_id: string
          conversation_id: string
          created_at?: string
          data: Json
          id?: string
          position?: never
          type: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          by_support?: boolean
          client_id?: string
          conversation_id?: string
          created_at?: string
          data?: Json
          id?: string
          position?: never
          type?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversation_items_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversation_items_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_model_picks: {
        Row: {
          conversation_id: string
          effort: string | null
          model: string | null
          updated_at: string
          updated_by: string | null
          workspace_id: string
        }
        Insert: {
          conversation_id: string
          effort?: string | null
          model?: string | null
          updated_at?: string
          updated_by?: string | null
          workspace_id: string
        }
        Update: {
          conversation_id?: string
          effort?: string | null
          model?: string | null
          updated_at?: string
          updated_by?: string | null
          workspace_id?: string
        }
        Relationships: []
      }
      conversations: {
        Row: {
          cap_cents: number | null
          claude_session_id: string | null
          cost_cents: number
          agent_models: Json
          chat_model: Json | null
          team_key: string | null
          created_at: string
          created_by: string | null
          id: string
          paused: boolean
          title: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          cap_cents?: number | null
          claude_session_id?: string | null
          cost_cents?: number
          agent_models?: Json
          chat_model?: Json | null
          team_key?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          paused?: boolean
          title?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          cap_cents?: number | null
          claude_session_id?: string | null
          cost_cents?: number
          agent_models?: Json
          chat_model?: Json | null
          team_key?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          paused?: boolean
          title?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      files: {
        Row: {
          claude_file_id: string
          conversation_id: string | null
          created_at: string
          id: string
          kind: string
          name: string
          size_bytes: number
          task_id: string | null
          workspace_id: string
        }
        Insert: {
          claude_file_id: string
          conversation_id?: string | null
          created_at?: string
          id?: string
          kind?: string
          name: string
          size_bytes?: number
          task_id?: string | null
          workspace_id: string
        }
        Update: {
          claude_file_id?: string
          conversation_id?: string | null
          created_at?: string
          id?: string
          kind?: string
          name?: string
          size_bytes?: number
          task_id?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "files_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "files_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "files_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_credentials: {
        Row: {
          access_token_enc: string | null
          access_token_expires_at: string | null
          integration_id: string
          secret_enc: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          access_token_enc?: string | null
          access_token_expires_at?: string | null
          integration_id: string
          secret_enc: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          access_token_enc?: string | null
          access_token_expires_at?: string | null
          integration_id?: string
          secret_enc?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: []
      }
      integrations: {
        Row: {
          account_email: string | null
          config: Json
          connected_by: string | null
          created_at: string
          id: string
          is_default: boolean
          label: string
          provider: string
          scopes: string[]
          share_access: string | null
          share_id: string | null
          shared_from: string | null
          status: string
          workspace_id: string
        }
        Insert: {
          account_email?: string | null
          config?: Json
          connected_by?: string | null
          created_at?: string
          id?: string
          is_default?: boolean
          label?: string
          provider: string
          scopes?: string[]
          share_access?: string | null
          share_id?: string | null
          shared_from?: string | null
          status?: string
          workspace_id: string
        }
        Update: {
          account_email?: string | null
          config?: Json
          connected_by?: string | null
          created_at?: string
          id?: string
          is_default?: boolean
          label?: string
          provider?: string
          scopes?: string[]
          share_access?: string | null
          share_id?: string | null
          shared_from?: string | null
          status?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "integrations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_briefings: {
        Row: { user_id: string; workspace_id: string; enabled: boolean; send_hour: number; last_sent_on: string | null; updated_at: string }
        Insert: { user_id: string; workspace_id: string; enabled?: boolean; send_hour?: number; last_sent_on?: string | null; updated_at?: string }
        Update: { user_id?: string; workspace_id?: string; enabled?: boolean; send_hour?: number; last_sent_on?: string | null; updated_at?: string }
        Relationships: []
      }
      weekly_digests: {
        Row: { user_id: string; workspace_id: string; enabled: boolean; last_sent_on: string | null; updated_at: string }
        Insert: { user_id: string; workspace_id: string; enabled?: boolean; last_sent_on?: string | null; updated_at?: string }
        Update: { user_id?: string; workspace_id?: string; enabled?: boolean; last_sent_on?: string | null; updated_at?: string }
        Relationships: []
      }
      admin_weekly_reports: {
        Row: { user_id: string; enabled: boolean; last_sent_on: string | null; updated_at: string }
        Insert: { user_id: string; enabled?: boolean; last_sent_on?: string | null; updated_at?: string }
        Update: { user_id?: string; enabled?: boolean; last_sent_on?: string | null; updated_at?: string }
        Relationships: []
      }
      spend_guards: {
        Row: { workspace_id: string; hourly_usd: number | null; resumed_at: string | null; resumed_by: string | null; tripped_at: string | null; updated_at: string; updated_by: string | null }
        Insert: { workspace_id: string; hourly_usd?: number | null; resumed_at?: string | null; resumed_by?: string | null; tripped_at?: string | null; updated_at?: string; updated_by?: string | null }
        Update: { workspace_id?: string; hourly_usd?: number | null; resumed_at?: string | null; resumed_by?: string | null; tripped_at?: string | null; updated_at?: string; updated_by?: string | null }
        Relationships: []
      }
      status_notices: {
        Row: { id: string; title: string; body: string; level: string; started_at: string; resolved_at: string | null; created_by: string | null; updated_at: string }
        Insert: { id?: string; title: string; body?: string; level?: string; started_at?: string; resolved_at?: string | null; created_by?: string | null; updated_at?: string }
        Update: { id?: string; title?: string; body?: string; level?: string; started_at?: string; resolved_at?: string | null; created_by?: string | null; updated_at?: string }
        Relationships: []
      }
      backup_checks: {
        Row: { id: string; kind: string; ok: boolean | null; results: Json; counts: Json | null; note: string | null; created_by: string | null; created_at: string }
        Insert: { id?: string; kind?: string; ok?: boolean | null; results?: Json; counts?: Json | null; note?: string | null; created_by?: string | null; created_at?: string }
        Update: { id?: string; kind?: string; ok?: boolean | null; results?: Json; counts?: Json | null; note?: string | null; created_by?: string | null; created_at?: string }
        Relationships: []
      }
      status_days: {
        Row: { day: string; component: string; checks: number; failures: number; updated_at: string }
        Insert: { day: string; component: string; checks?: number; failures?: number; updated_at?: string }
        Update: { day?: string; component?: string; checks?: number; failures?: number; updated_at?: string }
        Relationships: []
      }
      seo_watch: {
        Row: { workspace_id: string; enabled: boolean; last_sent_on: string | null; last_issues: Json | null; updated_at: string }
        Insert: { workspace_id: string; enabled?: boolean; last_sent_on?: string | null; last_issues?: Json | null; updated_at?: string }
        Update: { workspace_id?: string; enabled?: boolean; last_sent_on?: string | null; last_issues?: Json | null; updated_at?: string }
        Relationships: []
      }
      monthly_reports: {
        Row: { user_id: string; workspace_id: string; enabled: boolean; last_month: string | null; updated_at: string }
        Insert: { user_id: string; workspace_id: string; enabled?: boolean; last_month?: string | null; updated_at?: string }
        Update: { user_id?: string; workspace_id?: string; enabled?: boolean; last_month?: string | null; updated_at?: string }
        Relationships: []
      }
      social_posts: {
        Row: {
          id: string
          workspace_id: string
          network: string
          account: string
          payload: Json
          publish_at: string
          status: string
          result: string | null
          published_at: string | null
          created_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          workspace_id: string
          network: string
          account: string
          payload: Json
          publish_at: string
          status?: string
          result?: string | null
          published_at?: string | null
          created_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          workspace_id?: string
          network?: string
          account?: string
          payload?: Json
          publish_at?: string
          status?: string
          result?: string | null
          published_at?: string | null
          created_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      whatsapp_messages: {
        Row: {
          id: string
          workspace_id: string
          integration_id: string | null
          wa_message_id: string
          direction: string
          contact_wa_id: string
          contact_name: string | null
          type: string
          body: string
          status: string
          error: string | null
          sent_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          workspace_id: string
          integration_id?: string | null
          wa_message_id: string
          direction: string
          contact_wa_id: string
          contact_name?: string | null
          type?: string
          body?: string
          status?: string
          error?: string | null
          sent_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          workspace_id?: string
          integration_id?: string | null
          wa_message_id?: string
          direction?: string
          contact_wa_id?: string
          contact_name?: string | null
          type?: string
          body?: string
          status?: string
          error?: string | null
          sent_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      booking_pages: {
        Row: {
          id: string
          workspace_id: string
          site_id: string
          enabled: boolean
          time_zone: string
          services: Json
          hours: Json
          closed_dates: Json
          min_notice_minutes: number
          max_days_ahead: number
          buffer_minutes: number
          step_minutes: number
          capacity: number
          clock: string
          calendar_provider: string | null
          calendar_account: string | null
          contact_email: string | null
          contact_phone: string | null
          confirmation_note: string | null
          calendar_warned_at: string | null
          created_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          workspace_id: string
          site_id: string
          enabled?: boolean
          time_zone: string
          services?: Json
          hours?: Json
          closed_dates?: Json
          min_notice_minutes?: number
          max_days_ahead?: number
          buffer_minutes?: number
          step_minutes?: number
          capacity?: number
          clock?: string
          calendar_provider?: string | null
          calendar_account?: string | null
          contact_email?: string | null
          contact_phone?: string | null
          confirmation_note?: string | null
          calendar_warned_at?: string | null
          created_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          workspace_id?: string
          site_id?: string
          enabled?: boolean
          time_zone?: string
          services?: Json
          hours?: Json
          closed_dates?: Json
          min_notice_minutes?: number
          max_days_ahead?: number
          buffer_minutes?: number
          step_minutes?: number
          capacity?: number
          clock?: string
          calendar_provider?: string | null
          calendar_account?: string | null
          contact_email?: string | null
          contact_phone?: string | null
          confirmation_note?: string | null
          calendar_warned_at?: string | null
          created_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      bookings: {
        Row: {
          id: string
          workspace_id: string
          site_id: string
          page_id: string
          reference: string
          service_name: string
          service_minutes: number
          starts_at: string
          ends_at: string
          customer_name: string
          customer_email: string
          customer_phone: string | null
          note: string | null
          status: string
          cancelled_by: string | null
          cancelled_at: string | null
          cancel_token_hash: string
          calendar_provider: string | null
          calendar_account: string | null
          calendar_event_id: string | null
          calendar_error: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          workspace_id: string
          site_id: string
          page_id: string
          reference: string
          service_name: string
          service_minutes: number
          starts_at: string
          ends_at: string
          customer_name: string
          customer_email: string
          customer_phone?: string | null
          note?: string | null
          status?: string
          cancelled_by?: string | null
          cancelled_at?: string | null
          cancel_token_hash: string
          calendar_provider?: string | null
          calendar_account?: string | null
          calendar_event_id?: string | null
          calendar_error?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          workspace_id?: string
          site_id?: string
          page_id?: string
          reference?: string
          service_name?: string
          service_minutes?: number
          starts_at?: string
          ends_at?: string
          customer_name?: string
          customer_email?: string
          customer_phone?: string | null
          note?: string | null
          status?: string
          cancelled_by?: string | null
          cancelled_at?: string | null
          cancel_token_hash?: string
          calendar_provider?: string | null
          calendar_account?: string | null
          calendar_event_id?: string | null
          calendar_error?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      notification_preferences: {
        Row: {
          prefs: Json
          updated_at: string
          user_id: string
          workspace_id: string
        }
        Insert: {
          prefs?: Json
          updated_at?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          prefs?: Json
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_preferences_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          email: string
          full_name: string
          id: string
          job_title: string | null
          language: string
          phone: string | null
          timezone: string
          quiet_hours: Json | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          email: string
          full_name?: string
          id: string
          job_title?: string | null
          language?: string
          phone?: string | null
          timezone?: string
          quiet_hours?: Json | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          job_title?: string | null
          language?: string
          phone?: string | null
          timezone?: string
          quiet_hours?: Json | null
          updated_at?: string
        }
        Relationships: []
      }
      tasks: {
        Row: {
          agents: string[]
          cap_cents: number | null
          conversation_id: string | null
          cost_cents: number
          created_by: string | null
          error: string | null
          finished_at: string | null
          id: string
          request: string
          started_at: string
          status: Database["public"]["Enums"]["task_status"]
          steps: Json
          workflow_id: string | null
          workspace_id: string
        }
        Insert: {
          agents?: string[]
          cap_cents?: number | null
          conversation_id?: string | null
          cost_cents?: number
          created_by?: string | null
          error?: string | null
          finished_at?: string | null
          id?: string
          request: string
          started_at?: string
          status?: Database["public"]["Enums"]["task_status"]
          steps?: Json
          workflow_id?: string | null
          workspace_id: string
        }
        Update: {
          agents?: string[]
          cap_cents?: number | null
          conversation_id?: string | null
          cost_cents?: number
          created_by?: string | null
          error?: string | null
          finished_at?: string | null
          id?: string
          request?: string
          started_at?: string
          status?: Database["public"]["Enums"]["task_status"]
          steps?: Json
          workflow_id?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_workflow_fk"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      tool_approvals: {
        Row: {
          conversation_id: string
          created_at: string
          decided_at: string | null
          decided_by: string | null
          id: string
          input: Json
          requested_by: string | null
          second_person: string | null
          status: string
          tool_name: string
          tool_use_id: string
          workspace_id: string
        }
        Insert: {
          conversation_id: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          input: Json
          requested_by?: string | null
          second_person?: string | null
          status?: string
          tool_name: string
          tool_use_id: string
          workspace_id: string
        }
        Update: {
          conversation_id?: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          input?: Json
          requested_by?: string | null
          second_person?: string | null
          status?: string
          tool_name?: string
          tool_use_id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      trusted_actions: {
        Row: {
          created_at: string
          created_by: string | null
          expires_at: string | null
          id: string
          kind: "vercel_deploy" | "cloudflare_deploy" | "dns"
          last_used_at: string | null
          revoked_at: string | null
          revoked_by: string | null
          target: string
          use_count: number
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          id?: string
          kind: "vercel_deploy" | "cloudflare_deploy" | "dns"
          last_used_at?: string | null
          revoked_at?: string | null
          revoked_by?: string | null
          target: string
          use_count?: number
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          id?: string
          kind?: "vercel_deploy" | "cloudflare_deploy" | "dns"
          last_used_at?: string | null
          revoked_at?: string | null
          revoked_by?: string | null
          target?: string
          use_count?: number
          workspace_id?: string
        }
        Relationships: []
      }
      vercel_deploys: {
        Row: {
          conversation_id: string | null
          created_at: string
          created_by: string | null
          deployment_id: string
          error: string | null
          finished_at: string | null
          id: string
          production: boolean
          project: string
          site_id: string | null
          site_version: number | null
          source: "site" | "zip" | "rebuild" | "rollback"
          status: "building" | "ready" | "failed" | "canceled" | "timeout"
          url: string
          workspace_id: string
          zip_name: string | null
        }
        Insert: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          deployment_id: string
          error?: string | null
          finished_at?: string | null
          id?: string
          production?: boolean
          project: string
          site_id?: string | null
          site_version?: number | null
          source: "site" | "zip" | "rebuild" | "rollback"
          status?: "building" | "ready" | "failed" | "canceled" | "timeout"
          url?: string
          workspace_id: string
          zip_name?: string | null
        }
        Update: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          deployment_id?: string
          error?: string | null
          finished_at?: string | null
          id?: string
          production?: boolean
          project?: string
          site_id?: string | null
          site_version?: number | null
          source?: "site" | "zip" | "rebuild" | "rollback"
          status?: "building" | "ready" | "failed" | "canceled" | "timeout"
          url?: string
          workspace_id?: string
          zip_name?: string | null
        }
        Relationships: []
      }
      waitlist_entries: {
        Row: {
          company: string
          created_at: string
          email: string
          id: string
          invited_at: string | null
          joined_at: string | null
          name: string
          plan_key: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          source: string
          status: "waiting" | "invited" | "declined" | "joined"
          use_case: string
          user_id: string | null
        }
        Insert: {
          company?: string
          created_at?: string
          email: string
          id?: string
          invited_at?: string | null
          joined_at?: string | null
          name?: string
          plan_key?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source?: string
          status?: "waiting" | "invited" | "declined" | "joined"
          use_case?: string
          user_id?: string | null
        }
        Update: {
          company?: string
          created_at?: string
          email?: string
          id?: string
          invited_at?: string | null
          joined_at?: string | null
          name?: string
          plan_key?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source?: string
          status?: "waiting" | "invited" | "declined" | "joined"
          use_case?: string
          user_id?: string | null
        }
        Relationships: []
      }
      user_chat_settings: {
        Row: {
          effort: string | null
          model: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          effort?: string | null
          model?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          effort?: string | null
          model?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      workflows: {
        Row: {
          cap_usd: number
          created_at: string
          created_by: string | null
          day_of_week: number | null
          enabled: boolean
          frequency: string
          id: string
          instruction: string
          last_run_slot: string | null
          name: string
          time_of_day: string | null
          updated_at: string
          webhook_token_hash: string | null
          workspace_id: string
          steps: Json
        }
        Insert: {
          cap_usd?: number
          created_at?: string
          created_by?: string | null
          day_of_week?: number | null
          enabled?: boolean
          frequency?: string
          id?: string
          instruction: string
          last_run_slot?: string | null
          name: string
          time_of_day?: string | null
          updated_at?: string
          webhook_token_hash?: string | null
          workspace_id: string
          steps?: Json
        }
        Update: {
          cap_usd?: number
          created_at?: string
          created_by?: string | null
          day_of_week?: number | null
          enabled?: boolean
          frequency?: string
          id?: string
          instruction?: string
          last_run_slot?: string | null
          name?: string
          time_of_day?: string | null
          updated_at?: string
          webhook_token_hash?: string | null
          workspace_id?: string
          steps?: Json
        }
        Relationships: [
          {
            foreignKeyName: "workflows_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_invites: {
        Row: {
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string | null
          role: Database["public"]["Enums"]["workspace_role"]
          status: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          role?: Database["public"]["Enums"]["workspace_role"]
          status?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          role?: Database["public"]["Enums"]["workspace_role"]
          status?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_invites_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_requests: {
        Row: {
          admins_notified_at: string | null
          created_at: string
          decided_at: string | null
          decided_by: string | null
          id: string
          name: string
          reason: string | null
          status: "pending" | "approved" | "declined"
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          admins_notified_at?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          name: string
          reason?: string | null
          status?: "pending" | "approved" | "declined"
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          admins_notified_at?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          name?: string
          reason?: string | null
          status?: "pending" | "approved" | "declined"
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: []
      }
      workspace_members: {
        Row: {
          created_at: string
          role: Database["public"]["Enums"]["workspace_role"]
          user_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          role?: Database["public"]["Enums"]["workspace_role"]
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          role?: Database["public"]["Enums"]["workspace_role"]
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspaces: {
        Row: {
          business_context: string
          company_size: string | null
          created_at: string
          created_by: string | null
          id: string
          industry: string | null
          logo_url: string | null
          monthly_limit_usd: number
          name: string
          quality: string
          slug: string
          task_cap_usd: number
          timezone: string
          updated_at: string
          spend_alert_level: number
          spend_alert_month: string | null
        }
        Insert: {
          business_context?: string
          company_size?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          industry?: string | null
          logo_url?: string | null
          monthly_limit_usd?: number
          name: string
          quality?: string
          slug: string
          task_cap_usd?: number
          timezone?: string
          updated_at?: string
          spend_alert_level?: number
          spend_alert_month?: string | null
        }
        Update: {
          business_context?: string
          company_size?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          industry?: string | null
          logo_url?: string | null
          monthly_limit_usd?: number
          name?: string
          quality?: string
          slug?: string
          task_cap_usd?: number
          timezone?: string
          updated_at?: string
          spend_alert_level?: number
          spend_alert_month?: string | null
        }
        Relationships: []
      }
      agent_registry: {
        Row: {
          category: string
          claude_agent_id: string | null
          claude_agent_version: number | null
          description: string
          enabled: boolean
          key: string
          name: string
          sort: number
          updated_at: string
          updated_by: string | null
          effort: string | null
          model: string | null
        }
        Insert: {
          category?: string
          claude_agent_id?: string | null
          claude_agent_version?: number | null
          description?: string
          enabled?: boolean
          key: string
          name: string
          sort?: number
          updated_at?: string
          updated_by?: string | null
          effort?: string | null
          model?: string | null
        }
        Update: {
          category?: string
          claude_agent_id?: string | null
          claude_agent_version?: number | null
          description?: string
          enabled?: boolean
          key?: string
          name?: string
          sort?: number
          updated_at?: string
          updated_by?: string | null
          effort?: string | null
          model?: string | null
        }
        Relationships: []
      }
      audit_logs: {
        Row: {
          action: string
          actor_email: string | null
          actor_id: string | null
          created_at: string
          details: Json
          id: number
          target_id: string | null
          target_type: string | null
          workspace_id: string | null
        }
        Insert: {
          action: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: never
          target_id?: string | null
          target_type?: string | null
          workspace_id?: string | null
        }
        Update: {
          action?: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: never
          target_id?: string | null
          target_type?: string | null
          workspace_id?: string | null
        }
        Relationships: []
      }
      knowledge_chunks: {
        Row: {
          content: string
          document_id: string
          id: number
          position: number
          search: unknown
          workspace_id: string
          embedding: string | null
        }
        Insert: {
          content: string
          document_id: string
          id?: never
          position: number
          search?: unknown
          workspace_id: string
          embedding?: string | null
        }
        Update: {
          content?: string
          document_id?: string
          id?: never
          position?: number
          search?: unknown
          workspace_id?: string
          embedding?: string | null
        }
        Relationships: []
      }
      knowledge_documents: {
        Row: {
          char_count: number
          chunk_count: number
          created_at: string
          created_by: string | null
          file_name: string | null
          id: string
          mime_type: string | null
          title: string
          workspace_id: string
        }
        Insert: {
          char_count?: number
          chunk_count?: number
          created_at?: string
          created_by?: string | null
          file_name?: string | null
          id?: string
          mime_type?: string | null
          title: string
          workspace_id: string
        }
        Update: {
          char_count?: number
          chunk_count?: number
          created_at?: string
          created_by?: string | null
          file_name?: string | null
          id?: string
          mime_type?: string | null
          title?: string
          workspace_id?: string
        }
        Relationships: []
      }
      memory_entries: {
        Row: {
          category: string
          content: string
          created_at: string
          created_by: string | null
          id: string
          source: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          category?: string
          content: string
          created_at?: string
          created_by?: string | null
          id?: string
          source?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          category?: string
          content?: string
          created_at?: string
          created_by?: string | null
          id?: string
          source?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: []
      }
      notifications: {
        Row: {
          body: string
          created_at: string
          id: string
          kind: string
          link: string | null
          read_at: string | null
          title: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          body?: string
          created_at?: string
          id?: string
          kind?: string
          link?: string | null
          read_at?: string | null
          title: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          kind?: string
          link?: string | null
          read_at?: string | null
          title?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          device: string
          endpoint: string
          id: string
          last_sent_at: string | null
          p256dh: string
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          device?: string
          endpoint: string
          id?: string
          last_sent_at?: string | null
          p256dh: string
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          device?: string
          endpoint?: string
          id?: string
          last_sent_at?: string | null
          p256dh?: string
          user_id?: string
        }
        Relationships: []
      }
      platform_accounts: {
        Row: {
          admins_notified_at: string | null
          created_at: string
          is_admin: boolean
          reviewed_at: string | null
          reviewed_by: string | null
          status: Database["public"]["Enums"]["account_status"]
          status_reason: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          admins_notified_at?: string | null
          created_at?: string
          is_admin?: boolean
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["account_status"]
          status_reason?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          admins_notified_at?: string | null
          created_at?: string
          is_admin?: boolean
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["account_status"]
          status_reason?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      platform_settings: {
        Row: {
          announcement: string | null
          default_monthly_limit_usd: number
          default_task_cap_usd: number
          demo_video_url: string | null
          id: number
          maintenance_message: string
          maintenance_mode: boolean
          require_approval: boolean
          updated_at: string
          updated_by: string | null
          external_models: Json
        }
        Insert: {
          announcement?: string | null
          default_monthly_limit_usd?: number
          default_task_cap_usd?: number
          demo_video_url?: string | null
          id?: number
          maintenance_message?: string
          maintenance_mode?: boolean
          require_approval?: boolean
          updated_at?: string
          updated_by?: string | null
          external_models?: Json
        }
        Update: {
          announcement?: string | null
          default_monthly_limit_usd?: number
          default_task_cap_usd?: number
          demo_video_url?: string | null
          id?: number
          maintenance_message?: string
          maintenance_mode?: boolean
          require_approval?: boolean
          updated_at?: string
          updated_by?: string | null
          external_models?: Json
        }
        Relationships: []
      }
      site_versions: {
        Row: {
          created_at: string
          created_by: string | null
          file_count: number
          files: Json
          id: string
          note: string | null
          site_id: string
          total_bytes: number
          version: number
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          file_count?: number
          files?: Json
          id?: string
          note?: string | null
          site_id: string
          total_bytes?: number
          version: number
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          file_count?: number
          files?: Json
          id?: string
          note?: string | null
          site_id?: string
          total_bytes?: number
          version?: number
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "site_versions_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      site_link_checks: {
        Row: {
          site_id: string
          workspace_id: string
          url: string
          kind: string
          checked_at: string | null
          claimed_at: string | null
          ok: boolean | null
          broken: boolean | null
          summary: string | null
        }
        Insert: {
          site_id: string
          workspace_id: string
          url: string
          kind: string
          checked_at?: string | null
          claimed_at?: string | null
          ok?: boolean | null
          broken?: boolean | null
          summary?: string | null
        }
        Update: {
          site_id?: string
          workspace_id?: string
          url?: string
          kind?: string
          checked_at?: string | null
          claimed_at?: string | null
          ok?: boolean | null
          broken?: boolean | null
          summary?: string | null
        }
        Relationships: []
      }
      site_visit_days: {
        Row: {
          site_id: string
          workspace_id: string
          day: string
          kind: string
          key: string
          views: number
          visitors: number
        }
        Insert: {
          site_id: string
          workspace_id: string
          day: string
          kind: string
          key?: string
          views?: number
          visitors?: number
        }
        Update: {
          site_id?: string
          workspace_id?: string
          day?: string
          kind?: string
          key?: string
          views?: number
          visitors?: number
        }
        Relationships: []
      }
      site_visitors: {
        Row: {
          site_id: string
          day: string
          visitor: string
          key: string
        }
        Insert: {
          site_id: string
          day: string
          visitor: string
          key?: string
        }
        Update: {
          site_id?: string
          day?: string
          visitor?: string
          key?: string
        }
        Relationships: []
      }
      workspace_controls: {
        Row: {
          workspace_id: string
          auto_topup_usd: number
          retention_days: number | null
          two_person: string[]
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          workspace_id: string
          auto_topup_usd?: number
          retention_days?: number | null
          two_person?: string[]
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          workspace_id?: string
          auto_topup_usd?: number
          retention_days?: number | null
          two_person?: string[]
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      chat_cap_raises: {
        Row: {
          id: string
          workspace_id: string
          conversation_id: string
          cents: number
          automatic: boolean
          user_id: string | null
          created_at: string
        }
        Insert: {
          id?: string
          workspace_id: string
          conversation_id: string
          cents: number
          automatic?: boolean
          user_id?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          workspace_id?: string
          conversation_id?: string
          cents?: number
          automatic?: boolean
          user_id?: string | null
          created_at?: string
        }
        Relationships: []
      }
      n8n_workflow_versions: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          name: string
          reason: string
          snapshot: Json
          workflow_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          reason: string
          snapshot: Json
          workflow_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          reason?: string
          snapshot?: Json
          workflow_id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      site_n8n_forms: {
        Row: {
          created_at: string
          created_by: string | null
          last_error: string | null
          last_sent_at: string | null
          last_status: number | null
          site_id: string
          webhook_path: string
          workflow_id: string
          workflow_name: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          last_error?: string | null
          last_sent_at?: string | null
          last_status?: number | null
          site_id: string
          webhook_path: string
          workflow_id: string
          workflow_name?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          last_error?: string | null
          last_sent_at?: string | null
          last_status?: number | null
          site_id?: string
          webhook_path?: string
          workflow_id?: string
          workflow_name?: string
          workspace_id?: string
        }
        Relationships: []
      }
      site_review_links: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          last_viewed_at: string | null
          revoked_at: string | null
          site_id: string
          token: string
          views: number
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          last_viewed_at?: string | null
          revoked_at?: string | null
          site_id: string
          token: string
          views?: number
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          last_viewed_at?: string | null
          revoked_at?: string | null
          site_id?: string
          token?: string
          views?: number
          workspace_id?: string
        }
        Relationships: []
      }
      site_review_comments: {
        Row: {
          author_name: string
          body: string
          created_at: string
          id: string
          link_id: string | null
          page: string
          resolved_at: string | null
          resolved_by: string | null
          site_id: string
          version: number | null
          workspace_id: string
        }
        Insert: {
          author_name: string
          body: string
          created_at?: string
          id?: string
          link_id?: string | null
          page?: string
          resolved_at?: string | null
          resolved_by?: string | null
          site_id: string
          version?: number | null
          workspace_id: string
        }
        Update: {
          author_name?: string
          body?: string
          created_at?: string
          id?: string
          link_id?: string | null
          page?: string
          resolved_at?: string | null
          resolved_by?: string | null
          site_id?: string
          version?: number | null
          workspace_id?: string
        }
        Relationships: []
      }
      site_scheduled_updates: {
        Row: {
          created_at: string
          created_by: string | null
          done_at: string | null
          error: string | null
          id: string
          note: string | null
          run_at: string
          site_id: string
          started_at: string | null
          status: string
          target: string
          version: number
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          done_at?: string | null
          error?: string | null
          id?: string
          note?: string | null
          run_at: string
          site_id: string
          started_at?: string | null
          status?: string
          target?: string
          version: number
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          done_at?: string | null
          error?: string | null
          id?: string
          note?: string | null
          run_at?: string
          site_id?: string
          started_at?: string | null
          status?: string
          target?: string
          version?: number
          workspace_id?: string
        }
        Relationships: []
      }
      action_undos: {
        Row: {
          conversation_id: string | null
          created_at: string
          created_by: string | null
          done_at: string | null
          done_by: string | null
          error: string | null
          expires_at: string
          id: string
          label: string
          status: string
          tool_name: string
          tool_use_id: string
          undo_input: Json
          undo_tool: string
          workspace_id: string
        }
        Insert: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          done_at?: string | null
          done_by?: string | null
          error?: string | null
          expires_at?: string
          id?: string
          label: string
          status?: string
          tool_name: string
          tool_use_id: string
          undo_input?: Json
          undo_tool: string
          workspace_id: string
        }
        Update: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          done_at?: string | null
          done_by?: string | null
          error?: string | null
          expires_at?: string
          id?: string
          label?: string
          status?: string
          tool_name?: string
          tool_use_id?: string
          undo_input?: Json
          undo_tool?: string
          workspace_id?: string
        }
        Relationships: []
      }
      message_comments: {
        Row: {
          body: string
          conversation_id: string
          created_at: string
          excerpt: string
          id: string
          item_id: string
          sent_at: string | null
          user_id: string | null
          workspace_id: string
        }
        Insert: {
          body: string
          conversation_id: string
          created_at?: string
          excerpt?: string
          id?: string
          item_id: string
          sent_at?: string | null
          user_id?: string | null
          workspace_id: string
        }
        Update: {
          body?: string
          conversation_id?: string
          created_at?: string
          excerpt?: string
          id?: string
          item_id?: string
          sent_at?: string | null
          user_id?: string | null
          workspace_id?: string
        }
        Relationships: []
      }
      task_templates: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          prompt: string
          title: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          prompt: string
          title: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          prompt?: string
          title?: string
          workspace_id?: string
        }
        Relationships: []
      }
      support_access: {
        Row: {
          workspace_id: string
          user_id: string
          joined_at: string
          expires_at: string
        }
        Insert: {
          workspace_id: string
          user_id: string
          joined_at?: string
          expires_at: string
        }
        Update: {
          workspace_id?: string
          user_id?: string
          joined_at?: string
          expires_at?: string
        }
        Relationships: []
      }
      agent_team_copies: {
        Row: {
          key: string
          claude_agent_id: string
          fingerprint: string
          version: number
          updated_at: string
        }
        Insert: {
          key: string
          claude_agent_id: string
          fingerprint: string
          version?: number
          updated_at?: string
        }
        Update: {
          key?: string
          claude_agent_id?: string
          fingerprint?: string
          version?: number
          updated_at?: string
        }
        Relationships: []
      }
      integration_shares: {
        Row: {
          id: string
          integration_id: string
          from_workspace_id: string
          to_email: string
          access: string
          status: string
          to_workspace_id: string | null
          shared_by: string | null
          decided_by: string | null
          created_at: string
          decided_at: string | null
        }
        Insert: {
          id?: string
          integration_id: string
          from_workspace_id: string
          to_email: string
          access: string
          status?: string
          to_workspace_id?: string | null
          shared_by?: string | null
          decided_by?: string | null
          created_at?: string
          decided_at?: string | null
        }
        Update: {
          id?: string
          integration_id?: string
          from_workspace_id?: string
          to_email?: string
          access?: string
          status?: string
          to_workspace_id?: string | null
          shared_by?: string | null
          decided_by?: string | null
          created_at?: string
          decided_at?: string | null
        }
        Relationships: []
      }
      sites: {
        Row: {
          conversation_id: string | null
          created_at: string
          created_by: string | null
          current_version: number | null
          expires_at: string
          id: string
          name: string
          slug: string
          status: string
          updated_at: string
          workspace_id: string
          custom_domain: string | null
          production_url: string | null
          production_version: number | null
          published_at: string | null
          domain_cert_arn: string | null
          domain_distribution_id: string | null
          domain_records: Json | null
          domain_status: string | null
          domain_target: string | null
        }
        Insert: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          current_version?: number | null
          expires_at?: string
          id?: string
          name: string
          slug: string
          status?: string
          updated_at?: string
          workspace_id: string
          custom_domain?: string | null
          production_url?: string | null
          production_version?: number | null
          published_at?: string | null
          domain_cert_arn?: string | null
          domain_distribution_id?: string | null
          domain_records?: Json | null
          domain_status?: string | null
          domain_target?: string | null
        }
        Update: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          current_version?: number | null
          expires_at?: string
          id?: string
          name?: string
          slug?: string
          status?: string
          updated_at?: string
          workspace_id?: string
          custom_domain?: string | null
          production_url?: string | null
          production_version?: number | null
          published_at?: string | null
          domain_cert_arn?: string | null
          domain_distribution_id?: string | null
          domain_records?: Json | null
          domain_status?: string | null
          domain_target?: string | null
        }
        Relationships: []
      }
      subscription_plans: {
        Row: {
          active: boolean
          allowed_agents: string[] | null
          created_at: string
          daily_limit_usd: number | null
          description: string
          features: string[]
          id: string
          is_public: boolean
          key: string
          max_integrations: number | null
          max_previews: number | null
          max_workflows: number | null
          monthly_limit_usd: number
          name: string
          price_label: string
          sort: number
          task_cap_usd: number
          updated_at: string
          stripe_price_id: string | null
          usage_markup_percent: number | null
          included_usage_usd: number
        }
        Insert: {
          active?: boolean
          allowed_agents?: string[] | null
          created_at?: string
          daily_limit_usd?: number | null
          description?: string
          features?: string[]
          id?: string
          is_public?: boolean
          key: string
          max_integrations?: number | null
          max_previews?: number | null
          max_workflows?: number | null
          monthly_limit_usd?: number
          name: string
          price_label?: string
          sort?: number
          task_cap_usd?: number
          updated_at?: string
          stripe_price_id?: string | null
          usage_markup_percent?: number | null
          included_usage_usd?: number
        }
        Update: {
          active?: boolean
          allowed_agents?: string[] | null
          created_at?: string
          daily_limit_usd?: number | null
          description?: string
          features?: string[]
          id?: string
          is_public?: boolean
          key?: string
          max_integrations?: number | null
          max_previews?: number | null
          max_workflows?: number | null
          monthly_limit_usd?: number
          name?: string
          price_label?: string
          sort?: number
          task_cap_usd?: number
          updated_at?: string
          stripe_price_id?: string | null
          usage_markup_percent?: number | null
          included_usage_usd?: number
        }
        Relationships: []
      }
      workspace_limits: {
        Row: {
          allowed_agents: string[] | null
          daily_limit_usd: number | null
          monthly_limit_usd: number | null
          note: string | null
          plan_id: string | null
          task_cap_usd: number | null
          updated_at: string
          updated_by: string | null
          workspace_id: string
        }
        Insert: {
          allowed_agents?: string[] | null
          daily_limit_usd?: number | null
          monthly_limit_usd?: number | null
          note?: string | null
          plan_id?: string | null
          task_cap_usd?: number | null
          updated_at?: string
          updated_by?: string | null
          workspace_id: string
        }
        Update: {
          allowed_agents?: string[] | null
          daily_limit_usd?: number | null
          monthly_limit_usd?: number | null
          note?: string | null
          plan_id?: string | null
          task_cap_usd?: number | null
          updated_at?: string
          updated_by?: string | null
          workspace_id?: string
        }
        Relationships: []
      }
      custom_agents: {
        Row: {
          claude_agent_id: string | null
          claude_agent_version: number | null
          created_at: string
          created_by: string | null
          description: string
          enabled: boolean
          id: string
          instructions: string
          last_run_at: string | null
          max_cost_usd: number
          model: string
          name: string
          runs: number
          updated_at: string
          web_access: boolean
          workspace_id: string
          tools: string[]
          provider: string
        }
        Insert: {
          claude_agent_id?: string | null
          claude_agent_version?: number | null
          created_at?: string
          created_by?: string | null
          description?: string
          enabled?: boolean
          id?: string
          instructions: string
          last_run_at?: string | null
          max_cost_usd?: number
          model?: string
          name: string
          runs?: number
          updated_at?: string
          web_access?: boolean
          workspace_id: string
          tools?: string[]
          provider?: string
        }
        Update: {
          claude_agent_id?: string | null
          claude_agent_version?: number | null
          created_at?: string
          created_by?: string | null
          description?: string
          enabled?: boolean
          id?: string
          instructions?: string
          last_run_at?: string | null
          max_cost_usd?: number
          model?: string
          name?: string
          runs?: number
          updated_at?: string
          web_access?: boolean
          workspace_id?: string
          tools?: string[]
          provider?: string
        }
        Relationships: []
      }
      workflow_versions: {
        Row: {
          cap_usd: number
          changed_by: string | null
          created_at: string
          day_of_week: number | null
          frequency: string
          id: number
          instruction: string
          name: string
          steps: Json
          time_of_day: string | null
          version: number
          workflow_id: string
          workspace_id: string
        }
        Insert: {
          cap_usd: number
          changed_by?: string | null
          created_at?: string
          day_of_week?: number | null
          frequency: string
          id?: never
          instruction: string
          name: string
          steps?: Json
          time_of_day?: string | null
          version: number
          workflow_id: string
          workspace_id: string
        }
        Update: {
          cap_usd?: number
          changed_by?: string | null
          created_at?: string
          day_of_week?: number | null
          frequency?: string
          id?: never
          instruction?: string
          name?: string
          steps?: Json
          time_of_day?: string | null
          version?: number
          workflow_id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      usage_reports: {
        Row: {
          id: string
          workspace_id: string
          period_start: string
          period_end: string
          from_cents: number
          to_cents: number
          identifier: string
          status: string
          error: string | null
          created_at: string
          sent_at: string | null
        }
        Insert: {
          id?: string
          workspace_id: string
          period_start: string
          period_end: string
          from_cents: number
          to_cents: number
          identifier: string
          status?: string
          error?: string | null
          created_at?: string
          sent_at?: string | null
        }
        Update: {
          id?: string
          workspace_id?: string
          period_start?: string
          period_end?: string
          from_cents?: number
          to_cents?: number
          identifier?: string
          status?: string
          error?: string | null
          created_at?: string
          sent_at?: string | null
        }
        Relationships: []
      }
      workspace_billing: {
        Row: {
          cancel_at_period_end: boolean
          current_period_end: string | null
          current_period_start: string | null
          usage_item_id: string | null
          plan_id: string | null
          status: string | null
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          cancel_at_period_end?: boolean
          current_period_end?: string | null
          current_period_start?: string | null
          usage_item_id?: string | null
          plan_id?: string | null
          status?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          cancel_at_period_end?: boolean
          current_period_end?: string | null
          current_period_start?: string | null
          usage_item_id?: string | null
          plan_id?: string | null
          status?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: []
      }
      stripe_events: {
        Row: {
          id: string
          received_at: string
          type: string
        }
        Insert: {
          id: string
          received_at?: string
          type: string
        }
        Update: {
          id?: string
          received_at?: string
          type?: string
        }
        Relationships: []
      }
      site_form_submissions: {
        Row: {
          created_at: string
          data: Json
          form_name: string
          id: string
          page: string | null
          site_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          data: Json
          form_name?: string
          id?: string
          page?: string | null
          site_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          data?: Json
          form_name?: string
          id?: string
          page?: string | null
          site_id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      conversation_shares: {
        Row: {
          conversation_id: string
          created_at: string
          created_by: string | null
          id: string
          last_viewed_at: string | null
          revoked_at: string | null
          token: string
          views: number
          workspace_id: string
        }
        Insert: {
          conversation_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          last_viewed_at?: string | null
          revoked_at?: string | null
          token: string
          views?: number
          workspace_id: string
        }
        Update: {
          conversation_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          last_viewed_at?: string | null
          revoked_at?: string | null
          token?: string
          views?: number
          workspace_id?: string
        }
        Relationships: []
      }
      maintenance_visitors: {
        Row: {
          email: string
          last_seen_at: string
          notified_at: string | null
          user_id: string
        }
        Insert: {
          email: string
          last_seen_at?: string
          notified_at?: string | null
          user_id: string
        }
        Update: {
          email?: string
          last_seen_at?: string
          notified_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      message_feedback: {
        Row: {
          admin_note: string
          conversation_id: string
          created_at: string
          id: string
          item_id: string
          lesson: string
          lesson_ref: string | null
          lesson_scope: "workspace" | "everyone" | null
          message: string
          note: string
          notified_at: string | null
          rating: "up" | "down"
          request: string
          resolved_at: string | null
          resolved_by: string | null
          status: "open" | "resolved"
          updated_at: string
          user_id: string
          workspace_id: string
        }
        Insert: {
          admin_note?: string
          conversation_id: string
          created_at?: string
          id?: string
          item_id: string
          lesson?: string
          lesson_ref?: string | null
          lesson_scope?: "workspace" | "everyone" | null
          message?: string
          note?: string
          notified_at?: string | null
          rating: "up" | "down"
          request?: string
          resolved_at?: string | null
          resolved_by?: string | null
          status?: "open" | "resolved"
          updated_at?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          admin_note?: string
          conversation_id?: string
          created_at?: string
          id?: string
          item_id?: string
          lesson?: string
          lesson_ref?: string | null
          lesson_scope?: "workspace" | "everyone" | null
          message?: string
          note?: string
          notified_at?: string | null
          rating?: "up" | "down"
          request?: string
          resolved_at?: string | null
          resolved_by?: string | null
          status?: "open" | "resolved"
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      baba_lessons: {
        Row: {
          content: string
          created_at: string
          created_by: string | null
          enabled: boolean
          feedback_id: string | null
          id: string
          updated_at: string
        }
        Insert: {
          content: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          feedback_id?: string | null
          id?: string
          updated_at?: string
        }
        Update: {
          content?: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          feedback_id?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      match_knowledge_chunks: {
        Args: { ws: string; query_embedding: string; match_count?: number }
        Returns: { id: number; document_id: string; chunk_position: number; content: string; similarity: number }[]
      }
      accept_invite: { Args: { invite_id: string }; Returns: string }
      rate_limit_hit: { Args: { p_key: string; p_max: number; p_window_seconds: number }; Returns: number }
      create_workspace: { Args: { workspace_name: string }; Returns: string }
      request_workspace: { Args: { workspace_name: string }; Returns: Json }
      decide_workspace_request: { Args: { p_request: string; p_admin: string; p_approve: boolean; p_reason?: string }; Returns: string | null }
      decline_invite: { Args: { invite_id: string }; Returns: undefined }
      my_account_has_password: { Args: Record<PropertyKey, never>; Returns: boolean }
      ensure_workspace: { Args: Record<PropertyKey, never>; Returns: string }
      book_slot: { Args: { p_page_id: string; p_starts_at: string; p_ends_at: string; p_details: Json }; Returns: string | null }
      record_site_visit: { Args: { p_site: string; p_workspace: string; p_day: string; p_path: string; p_visitor: string; p_source: string }; Returns: undefined }
      accept_integration_share: { Args: { p_share: string; p_workspace: string; p_user: string }; Returns: string }
      delete_my_account: { Args: Record<PropertyKey, never>; Returns: undefined }
      transfer_ownership: { Args: { ws: string; new_owner: string }; Returns: undefined }
      my_invites: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          workspace_name: string
          role: Database["public"]["Enums"]["workspace_role"]
          invited_at: string
        }[]
      }
    }
    Enums: {
      account_status: "pending_approval" | "approved" | "rejected" | "suspended" | "deactivated"
      task_status: "running" | "succeeded" | "failed" | "paused" | "needs_approval"
      workspace_role: "owner" | "admin" | "member" | "viewer"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type PublicSchema = Database["public"]

export type Tables<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Row"]
export type TablesInsert<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Insert"]
export type TablesUpdate<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Update"]
export type Enums<T extends keyof PublicSchema["Enums"]> = PublicSchema["Enums"][T]
