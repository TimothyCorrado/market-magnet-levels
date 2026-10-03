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
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      chain_snapshots: {
        Row: {
          captured_at: string
          created_at: string
          expiration: string
          id: string
          snap_date: string
          snap_type: string
          spot: number | null
          strikes: Json
          symbol: string
        }
        Insert: {
          captured_at?: string
          created_at?: string
          expiration: string
          id?: string
          snap_date: string
          snap_type?: string
          spot?: number | null
          strikes: Json
          symbol: string
        }
        Update: {
          captured_at?: string
          created_at?: string
          expiration?: string
          id?: string
          snap_date?: string
          snap_type?: string
          spot?: number | null
          strikes?: Json
          symbol?: string
        }
        Relationships: []
      }
      change_log: {
        Row: {
          author: string
          category: string
          created_at: string
          description: string
          entry_date: string
          feature: string
          id: string
          source_prompt: string | null
          status: string
          version: string | null
        }
        Insert: {
          author?: string
          category?: string
          created_at?: string
          description: string
          entry_date?: string
          feature: string
          id?: string
          source_prompt?: string | null
          status?: string
          version?: string | null
        }
        Update: {
          author?: string
          category?: string
          created_at?: string
          description?: string
          entry_date?: string
          feature?: string
          id?: string
          source_prompt?: string | null
          status?: string
          version?: string | null
        }
        Relationships: []
      }
      day_validations: {
        Row: {
          accuracy: Json | null
          close: Json | null
          close_price: number | null
          created_at: string
          day_type: string | null
          finalized: boolean
          high_price: number | null
          id: string
          intraday_latest: Json | null
          lessons: Json | null
          low_price: number | null
          migration: Json | null
          open_price: number | null
          premarket: Json | null
          scorecard: Json | null
          ticker: string
          trade_date: string
          updated_at: string
        }
        Insert: {
          accuracy?: Json | null
          close?: Json | null
          close_price?: number | null
          created_at?: string
          day_type?: string | null
          finalized?: boolean
          high_price?: number | null
          id?: string
          intraday_latest?: Json | null
          lessons?: Json | null
          low_price?: number | null
          migration?: Json | null
          open_price?: number | null
          premarket?: Json | null
          scorecard?: Json | null
          ticker: string
          trade_date: string
          updated_at?: string
        }
        Update: {
          accuracy?: Json | null
          close?: Json | null
          close_price?: number | null
          created_at?: string
          day_type?: string | null
          finalized?: boolean
          high_price?: number | null
          id?: string
          intraday_latest?: Json | null
          lessons?: Json | null
          low_price?: number | null
          migration?: Json | null
          open_price?: number | null
          premarket?: Json | null
          scorecard?: Json | null
          ticker?: string
          trade_date?: string
          updated_at?: string
        }
        Relationships: []
      }
      options_cache: {
        Row: {
          cache_key: string
          data: Json
          updated_at: string
        }
        Insert: {
          cache_key: string
          data: Json
          updated_at?: string
        }
        Update: {
          cache_key?: string
          data?: Json
          updated_at?: string
        }
        Relationships: []
      }
      project_memory: {
        Row: {
          key: string
          updated_at: string
          value: Json
        }
        Insert: {
          key: string
          updated_at?: string
          value?: Json
        }
        Update: {
          key?: string
          updated_at?: string
          value?: Json
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          inst: string
          last_sent_at: string | null
          p256dh: string
          states: Json | null
          threshold_m: number
          updated_at: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          inst?: string
          last_sent_at?: string | null
          p256dh: string
          states?: Json | null
          threshold_m?: number
          updated_at?: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          inst?: string
          last_sent_at?: string | null
          p256dh?: string
          states?: Json | null
          threshold_m?: number
          updated_at?: string
        }
        Relationships: []
      }
      setup_outcomes: {
        Row: {
          adverse_excursion_pct: number | null
          bias: string | null
          call_grade: string | null
          call_score: number | null
          call_success: boolean | null
          close_price: number
          confidence_score: number | null
          created_at: string
          day_type: string | null
          favorable_excursion_pct: number | null
          futures_overnight_pct: number | null
          futures_score: number | null
          futures_state: string | null
          gamma_migration_class: string | null
          gamma_migration_score: number | null
          gamma_regime: string | null
          high_price: number | null
          id: string
          institutional_gravity: number | null
          low_price: number | null
          minutes_to_call_wall: number | null
          minutes_to_gamma_wall: number | null
          minutes_to_magnet: number | null
          minutes_to_put_wall: number | null
          move_pct: number | null
          open_price: number
          position_vs_gamma: string | null
          position_vs_magnet: string | null
          put_grade: string | null
          put_score: number | null
          put_success: boolean | null
          setup_fingerprint: string | null
          spx_confirm_strength: string | null
          target_hit_call_wall: boolean | null
          target_hit_gamma_wall: boolean | null
          target_hit_magnet: boolean | null
          target_hit_put_wall: boolean | null
          ticker: string
          top_confluence_score: number | null
          top_confluence_strike: number | null
          trade_date: string
          trade_quality_score: number | null
          updated_at: string
          wall_agreement_score: number | null
          wall_migration_class: string | null
          wall_migration_score: number | null
        }
        Insert: {
          adverse_excursion_pct?: number | null
          bias?: string | null
          call_grade?: string | null
          call_score?: number | null
          call_success?: boolean | null
          close_price: number
          confidence_score?: number | null
          created_at?: string
          day_type?: string | null
          favorable_excursion_pct?: number | null
          futures_overnight_pct?: number | null
          futures_score?: number | null
          futures_state?: string | null
          gamma_migration_class?: string | null
          gamma_migration_score?: number | null
          gamma_regime?: string | null
          high_price?: number | null
          id?: string
          institutional_gravity?: number | null
          low_price?: number | null
          minutes_to_call_wall?: number | null
          minutes_to_gamma_wall?: number | null
          minutes_to_magnet?: number | null
          minutes_to_put_wall?: number | null
          move_pct?: number | null
          open_price: number
          position_vs_gamma?: string | null
          position_vs_magnet?: string | null
          put_grade?: string | null
          put_score?: number | null
          put_success?: boolean | null
          setup_fingerprint?: string | null
          spx_confirm_strength?: string | null
          target_hit_call_wall?: boolean | null
          target_hit_gamma_wall?: boolean | null
          target_hit_magnet?: boolean | null
          target_hit_put_wall?: boolean | null
          ticker: string
          top_confluence_score?: number | null
          top_confluence_strike?: number | null
          trade_date: string
          trade_quality_score?: number | null
          updated_at?: string
          wall_agreement_score?: number | null
          wall_migration_class?: string | null
          wall_migration_score?: number | null
        }
        Update: {
          adverse_excursion_pct?: number | null
          bias?: string | null
          call_grade?: string | null
          call_score?: number | null
          call_success?: boolean | null
          close_price?: number
          confidence_score?: number | null
          created_at?: string
          day_type?: string | null
          favorable_excursion_pct?: number | null
          futures_overnight_pct?: number | null
          futures_score?: number | null
          futures_state?: string | null
          gamma_migration_class?: string | null
          gamma_migration_score?: number | null
          gamma_regime?: string | null
          high_price?: number | null
          id?: string
          institutional_gravity?: number | null
          low_price?: number | null
          minutes_to_call_wall?: number | null
          minutes_to_gamma_wall?: number | null
          minutes_to_magnet?: number | null
          minutes_to_put_wall?: number | null
          move_pct?: number | null
          open_price?: number
          position_vs_gamma?: string | null
          position_vs_magnet?: string | null
          put_grade?: string | null
          put_score?: number | null
          put_success?: boolean | null
          setup_fingerprint?: string | null
          spx_confirm_strength?: string | null
          target_hit_call_wall?: boolean | null
          target_hit_gamma_wall?: boolean | null
          target_hit_magnet?: boolean | null
          target_hit_put_wall?: boolean | null
          ticker?: string
          top_confluence_score?: number | null
          top_confluence_strike?: number | null
          trade_date?: string
          trade_quality_score?: number | null
          updated_at?: string
          wall_agreement_score?: number | null
          wall_migration_class?: string | null
          wall_migration_score?: number | null
        }
        Relationships: []
      }
      snapshots: {
        Row: {
          bucket_ts: string | null
          call_wall: number | null
          created_at: string
          current_price: number
          expected_move: number | null
          expiration: string
          gamma_magnet: number | null
          gamma_wall: number | null
          id: string
          oi_magnet: number | null
          put_wall: number | null
          resistances: Json | null
          supports: Json | null
          ticker: string
          vwap: number | null
        }
        Insert: {
          bucket_ts?: string | null
          call_wall?: number | null
          created_at?: string
          current_price: number
          expected_move?: number | null
          expiration: string
          gamma_magnet?: number | null
          gamma_wall?: number | null
          id?: string
          oi_magnet?: number | null
          put_wall?: number | null
          resistances?: Json | null
          supports?: Json | null
          ticker: string
          vwap?: number | null
        }
        Update: {
          bucket_ts?: string | null
          call_wall?: number | null
          created_at?: string
          current_price?: number
          expected_move?: number | null
          expiration?: string
          gamma_magnet?: number | null
          gamma_wall?: number | null
          id?: string
          oi_magnet?: number | null
          put_wall?: number | null
          resistances?: Json | null
          supports?: Json | null
          ticker?: string
          vwap?: number | null
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
