import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { infraEventBus } from '../core/eventBus';
import {
  buildSanitizedChildEnv,
  getWorkspaceRootForUser,
  listWorkspaceFiles,
  resolveSafeWorkspacePath,
  saveWorkspaceFile,
} from '../executionEngine';
import { checkOperationPermission } from '../permissionService';
import { redactSecrets } from '../safetyEngine';
import { buildValidatedZipArchive, isSecretArchivePath, ZipExportMetadata } from '../zipBuilder';
import { createPreEditSnapshot } from './gitEngine';

const execFileAsync = promisify(execFile);

export type GodotGenre = 'platformer_2d' | 'topdown_action_2d' | 'fps_3d' | 'mobile_arcade_2d';

export interface GodotProjectFile {
  path: string;
  content: string;
}

export interface GodotProjectBuildOptions {
  projectName: string;
  genre?: GodotGenre;
  includeMultiplayer?: boolean;
  includeMobileControls?: boolean;
  includeEnemyAi?: boolean;
}

export interface GodotValidationIssue {
  file: string;
  line?: number;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface GodotValidationReport {
  ok: boolean;
  godotVersionTarget: string;
  checkedFiles: number;
  errors: GodotValidationIssue[];
  warnings: GodotValidationIssue[];
  nativeGodotBinaryFound: boolean;
  nativeGodotChecked: boolean;
  nativeGodotOutput?: string;
}

function sanitizeProjectTitle(name: string): string {
  const clean = (name || 'INFRA Godot Game').replace(/["\r\n]/g, '').trim();
  return clean.slice(0, 80) || 'INFRA Godot Game';
}

function sanitizePackageSuffix(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 24) || 'infragame'
  );
}

function buildSignalBusGd(): string {
  return `extends Node
## Global SignalBus autoload for decoupled communication across scenes and HUD.

signal score_changed(new_score: int)
signal player_health_changed(current_hp: int, max_hp: int)
signal enemy_defeated(enemy_id: String, points: int)
signal player_died()
signal game_paused(is_paused: bool)
signal wave_started(wave_number: int)

var score: int = 0

func add_score(points: int) -> void:
\tscore += max(0, points)
\tscore_changed.emit(score)

func reset_session() -> void:
\tscore = 0
\tscore_changed.emit(score)
`;
}

function buildPlatformerPlayerGd(): string {
  return `extends CharacterBody2D
class_name PlatformerPlayer2D
## Robust Godot 4.x 2D Platformer Controller with coyote time, jump buffer,
## variable jump cut, smooth acceleration/friction, and SignalBus integration.

@export_group("Movement")
@export var move_speed: float = 280.0
@export var ground_acceleration: float = 2200.0
@export var ground_friction: float = 2400.0
@export var air_acceleration: float = 1500.0
@export var air_friction: float = 900.0

@export_group("Jumping & Gravity")
@export var jump_velocity: float = -460.0
@export var gravity_scale: float = 1.0
@export var fall_gravity_multiplier: float = 1.35
@export var coyote_time_sec: float = 0.12
@export var jump_buffer_sec: float = 0.12
@export var jump_cut_multiplier: float = 0.45

@export_group("Combat & Health")
@export var max_health: int = 100
@export var invulnerability_sec: float = 0.6

var _base_gravity: float = float(ProjectSettings.get_setting("physics/2d/default_gravity", 980.0))
var _coyote_timer: float = 0.0
var _jump_buffer_timer: float = 0.0
var _invuln_timer: float = 0.0
var _health: int = 100
var _facing: float = 1.0

@onready var visual_node: Node2D = get_node_or_null("Visual")

func _ready() -> void:
\t_health = max_health
\tSignalBus.player_health_changed.emit(_health, max_health)

func _physics_process(delta: float) -> void:
\tif _invuln_timer > 0.0:
\t\t_invuln_timer = maxf(0.0, _invuln_timer - delta)

\t# Update coyote time and jump input buffer
\tif is_on_floor():
\t\t_coyote_timer = coyote_time_sec
\telse:
\t\t_coyote_timer = maxf(0.0, _coyote_timer - delta)

\tif Input.is_action_just_pressed("jump"):
\t\t_jump_buffer_timer = jump_buffer_sec
\telse:
\t\t_jump_buffer_timer = maxf(0.0, _jump_buffer_timer - delta)

\t# Gravity with snappier downward arc
\tif not is_on_floor():
\t\tvar grav := _base_gravity * gravity_scale
\t\tif velocity.y > 0.0:
\t\t\tgrav *= fall_gravity_multiplier
\t\tvelocity.y += grav * delta

\t# Buffered + Coyote Jump
\tif _jump_buffer_timer > 0.0 and _coyote_timer > 0.0:
\t\tvelocity.y = jump_velocity
\t\t_coyote_timer = 0.0
\t\t_jump_buffer_timer = 0.0

\t# Variable jump height on release
\tif Input.is_action_just_released("jump") and velocity.y < 0.0:
\t\tvelocity.y *= jump_cut_multiplier

\t# Horizontal movement
\tvar input_dir: float = Input.get_axis("move_left", "move_right")
\tvar accel: float = ground_acceleration if is_on_floor() else air_acceleration
\tvar decel: float = ground_friction if is_on_floor() else air_friction

\tif absf(input_dir) > 0.01:
\t\t_facing = signf(input_dir)
\t\tvelocity.x = move_toward(velocity.x, input_dir * move_speed, accel * delta)
\telse:
\t\tvelocity.x = move_toward(velocity.x, 0.0, decel * delta)

\tif visual_node != null:
\t\tvisual_node.scale.x = _facing

\tmove_and_slide()

func apply_damage(amount: int) -> void:
\tif _invuln_timer > 0.0 or _health <= 0:
\t\treturn
\t_health = maxi(0, _health - maxi(1, amount))
\t_invuln_timer = invulnerability_sec
\tSignalBus.player_health_changed.emit(_health, max_health)
\tif _health == 0:
\t\tSignalBus.player_died.emit()
`;
}

function buildTopDownPlayerGd(): string {
  return `extends CharacterBody2D
class_name TopDownActionPlayer2D
## Godot 4.x 8-Directional Top-Down Action Controller with Dash & Attack Cooldown.

@export var move_speed: float = 260.0
@export var acceleration: float = 1800.0
@export var dash_speed: float = 640.0
@export var dash_duration_sec: float = 0.16
@export var dash_cooldown_sec: float = 0.65
@export var max_health: int = 100

var _health: int = 100
var _dash_timer: float = 0.0
var _dash_cooldown: float = 0.0
var _last_dir: Vector2 = Vector2.RIGHT

func _ready() -> void:
\t_health = max_health
\tSignalBus.player_health_changed.emit(_health, max_health)

func _physics_process(delta: float) -> void:
\t_dash_cooldown = maxf(0.0, _dash_cooldown - delta)
\tvar input_vec: Vector2 = Input.get_vector("move_left", "move_right", "move_up", "move_down")
\tif input_vec.length() > 0.05:
\t\t_last_dir = input_vec.normalized()

\tif Input.is_action_just_pressed("jump") and _dash_cooldown <= 0.0:
\t\t_dash_timer = dash_duration_sec
\t\t_dash_cooldown = dash_cooldown_sec

\tif _dash_timer > 0.0:
\t\t_dash_timer = maxf(0.0, _dash_timer - delta)
\t\tvelocity = _last_dir * dash_speed
\telse:
\t\tvar target_vel := input_vec.normalized() * move_speed
\t\tvelocity = velocity.move_toward(target_vel, acceleration * delta)

\tif Input.is_action_just_pressed("attack"):
\t\tSignalBus.add_score(5)

\tmove_and_slide()

func apply_damage(amount: int) -> void:
\t_health = maxi(0, _health - maxi(1, amount))
\tSignalBus.player_health_changed.emit(_health, max_health)
\tif _health == 0:
\t\tSignalBus.player_died.emit()
`;
}

function buildFps3DPlayerGd(): string {
  return `extends CharacterBody3D
class_name FirstPersonController3D
## Godot 4.x 3D First-Person Character Controller with mouse look, sprint, and jump.

@export var walk_speed: float = 6.0
@export var sprint_speed: float = 9.5
@export var jump_velocity: float = 5.2
@export var mouse_sensitivity: float = 0.0024
@export var max_health: int = 100

var _gravity: float = float(ProjectSettings.get_setting("physics/3d/default_gravity", 9.8))
var _health: int = 100

@onready var head: Node3D = get_node_or_null("Head")

func _ready() -> void:
\t_health = max_health
\tSignalBus.player_health_changed.emit(_health, max_health)
\tif OS.has_feature("pc"):
\t\tInput.mouse_mode = Input.MOUSE_MODE_CAPTURED

func _unhandled_input(event: InputEvent) -> void:
\tif event is InputEventMouseMotion and Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
\t\trotate_y(-event.relative.x * mouse_sensitivity)
\t\tif head != null:
\t\t\thead.rotate_x(-event.relative.y * mouse_sensitivity)
\t\t\thead.rotation.x = clampf(head.rotation.x, -1.4, 1.4)
\tif event.is_action_pressed("pause"):
\t\tInput.mouse_mode = Input.MOUSE_MODE_VISIBLE if Input.mouse_mode == Input.MOUSE_MODE_CAPTURED else Input.MOUSE_MODE_CAPTURED

func _physics_process(delta: float) -> void:
\tif not is_on_floor():
\t\tvelocity.y -= _gravity * delta

\tif Input.is_action_just_pressed("jump") and is_on_floor():
\t\tvelocity.y = jump_velocity

\tvar input_dir: Vector2 = Input.get_vector("move_left", "move_right", "move_up", "move_down")
\tvar direction: Vector3 = (transform.basis * Vector3(input_dir.x, 0.0, input_dir.y)).normalized()
\tvar target_speed: float = sprint_speed if Input.is_action_pressed("attack") else walk_speed

\tif direction != Vector3.ZERO:
\t\tvelocity.x = direction.x * target_speed
\t\tvelocity.z = direction.z * target_speed
\telse:
\t\tvelocity.x = move_toward(velocity.x, 0.0, walk_speed * delta * 8.0)
\t\tvelocity.z = move_toward(velocity.z, 0.0, walk_speed * delta * 8.0)

\tmove_and_slide()
`;
}

function buildEnemyAiGd(is3d: boolean): string {
  if (is3d) {
    return `extends CharacterBody3D
class_name EnemyFSM3D
## Godot 4.x 3D Enemy AI State Machine (PATROL / CHASE / ATTACK / DEAD).

enum State { PATROL, CHASE, ATTACK, DEAD }

@export var move_speed: float = 3.5
@export var chase_range: float = 12.0
@export var attack_range: float = 2.0
@export var max_health: int = 50

var state: State = State.PATROL
var _health: int = 50
var _patrol_dir: float = 1.0
var _patrol_timer: float = 2.5

func _ready() -> void:
\t_health = max_health

func _physics_process(delta: float) -> void:
\tif state == State.DEAD:
\t\treturn
\tvar player := get_tree().get_first_node_in_group("player") as Node3D
\tif player != null:
\t\tvar dist := global_position.distance_to(player.global_position)
\t\tif dist <= attack_range:
\t\t\tstate = State.ATTACK
\t\telif dist <= chase_range:
\t\t\tstate = State.CHASE
\t\telse:
\t\t\tstate = State.PATROL

\tmatch state:
\t\tState.PATROL:
\t\t\t_patrol_timer -= delta
\t\t\tif _patrol_timer <= 0.0:
\t\t\t\t_patrol_dir *= -1.0
\t\t\t\t_patrol_timer = 2.5
\t\t\tvelocity.x = _patrol_dir * move_speed * 0.6
\t\tState.CHASE:
\t\t\tif player != null:
\t\t\t\tvar dir := (player.global_position - global_position).normalized()
\t\t\t\tvelocity.x = dir.x * move_speed
\t\t\t\tvelocity.z = dir.z * move_speed
\t\tState.ATTACK:
\t\t\tvelocity = Vector3.ZERO
\tmove_and_slide()
`;
  }

  return `extends CharacterBody2D
class_name EnemyFSM2D
## Godot 4.x 2D Enemy Finite State Machine (PATROL / CHASE / ATTACK / DEAD).

enum State { PATROL, CHASE, ATTACK, DEAD }

@export var patrol_speed: float = 95.0
@export var chase_speed: float = 165.0
@export var detection_radius: float = 260.0
@export var attack_range: float = 38.0
@export var patrol_distance: float = 140.0
@export var max_health: int = 40
@export var score_reward: int = 25

var current_state: State = State.PATROL
var _spawn_pos: Vector2 = Vector2.ZERO
var _patrol_dir: float = 1.0
var _health: int = 40
var _attack_cooldown: float = 0.0

func _ready() -> void:
\t_spawn_pos = global_position
\t_health = max_health

func _physics_process(delta: float) -> void:
\tif current_state == State.DEAD:
\t\treturn

\t_attack_cooldown = maxf(0.0, _attack_cooldown - delta)
\tvar player := get_tree().get_first_node_in_group("player") as Node2D
\tvar dist_to_player: float = INF
\tif player != null:
\t\tdist_to_player = global_position.distance_to(player.global_position)

\tif dist_to_player <= attack_range:
\t\tcurrent_state = State.ATTACK
\telif dist_to_player <= detection_radius:
\t\tcurrent_state = State.CHASE
\telse:
\t\tcurrent_state = State.PATROL

\tmatch current_state:
\t\tState.PATROL:
\t\t\tif global_position.x > _spawn_pos.x + patrol_distance:
\t\t\t\t_patrol_dir = -1.0
\t\t\telif global_position.x < _spawn_pos.x - patrol_distance:
\t\t\t\t_patrol_dir = 1.0
\t\t\tvelocity.x = _patrol_dir * patrol_speed
\t\tState.CHASE:
\t\t\tif player != null:
\t\t\t\tvar dir_x := signf(player.global_position.x - global_position.x)
\t\t\t\tvelocity.x = dir_x * chase_speed
\t\tState.ATTACK:
\t\t\tvelocity = Vector2.ZERO
\t\t\tif _attack_cooldown <= 0.0 and player != null and player.has_method("apply_damage"):
\t\t\t\tplayer.call("apply_damage", 10)
\t\t\t\t_attack_cooldown = 1.1

\tmove_and_slide()

func take_damage(amount: int) -> void:
\tif current_state == State.DEAD:
\t\treturn
\t_health = maxi(0, _health - maxi(1, amount))
\tif _health == 0:
\t\tcurrent_state = State.DEAD
\t\tSignalBus.enemy_defeated.emit(name, score_reward)
\t\tSignalBus.add_score(score_reward)
\t\tqueue_free()
`;
}

function buildHudGd(includeMobileControls: boolean): string {
  return `extends CanvasLayer
class_name GameHUD
## Reactive Godot 4.x HUD with Pause Menu and optional Mobile Touch Controls.

@export var show_mobile_controls: bool = ${includeMobileControls ? 'true' : 'false'}

@onready var health_bar: ProgressBar = get_node_or_null("TopBar/HealthBar")
@onready var score_label: Label = get_node_or_null("TopBar/ScoreLabel")
@onready var pause_panel: Control = get_node_or_null("PausePanel")
@onready var mobile_controls: Control = get_node_or_null("MobileControls")

func _ready() -> void:
\tSignalBus.score_changed.connect(_on_score_changed)
\tSignalBus.player_health_changed.connect(_on_health_changed)
\t_on_score_changed(SignalBus.score)
\tif pause_panel != null:
\t\tpause_panel.visible = false
\tif mobile_controls != null:
\t\tmobile_controls.visible = show_mobile_controls or OS.has_feature("mobile")

func _unhandled_input(event: InputEvent) -> void:
\tif event.is_action_pressed("pause"):
\t\ttoggle_pause()

func toggle_pause() -> void:
\tvar next_paused := not get_tree().paused
\tget_tree().paused = next_paused
\tif pause_panel != null:
\t\tpause_panel.visible = next_paused
\tSignalBus.game_paused.emit(next_paused)

func _on_score_changed(new_score: int) -> void:
\tif score_label != null:
\t\tscore_label.text = "SCORE: %d" % new_score

func _on_health_changed(current_hp: int, max_hp: int) -> void:
\tif health_bar != null:
\t\thealth_bar.max_value = float(max(1, max_hp))
\t\thealth_bar.value = float(clampi(current_hp, 0, max_hp))

func _on_btn_left_down() -> void:
\tInput.action_press("move_left")

func _on_btn_left_up() -> void:
\tInput.action_release("move_left")

func _on_btn_right_down() -> void:
\tInput.action_press("move_right")

func _on_btn_right_up() -> void:
\tInput.action_release("move_right")

func _on_btn_jump_down() -> void:
\tInput.action_press("jump")

func _on_btn_jump_up() -> void:
\tInput.action_release("jump")
`;
}

function buildMultiplayerManagerGd(): string {
  return `extends Node
class_name MultiplayerManager
## Godot 4.x High-Level ENet Multiplayer Session Manager.

@export var default_port: int = 7777
@export var max_peers: int = 8

signal host_started(port: int)
signal client_connected(peer_id: int)
signal client_disconnected(peer_id: int)

func host_game(port: int = default_port) -> Error:
\tvar peer := ENetMultiplayerPeer.new()
\tvar err := peer.create_server(port, max_peers)
\tif err != OK:
\t\treturn err
\tmultiplayer.multiplayer_peer = peer
\tmultiplayer.peer_connected.connect(_on_peer_connected)
\tmultiplayer.peer_disconnected.connect(_on_peer_disconnected)
\thost_started.emit(port)
\treturn OK

func join_game(address: String = "127.0.0.1", port: int = default_port) -> Error:
\tvar peer := ENetMultiplayerPeer.new()
\tvar err := peer.create_client(address, port)
\tif err != OK:
\t\treturn err
\tmultiplayer.multiplayer_peer = peer
\treturn OK

func _on_peer_connected(peer_id: int) -> void:
\tclient_connected.emit(peer_id)

func _on_peer_disconnected(peer_id: int) -> void:
\tclient_disconnected.emit(peer_id)
`;
}

function buildProjectGodot(projectName: string, is3d: boolean): string {
  const safeName = sanitizeProjectTitle(projectName);
  const renderer = is3d ? 'mobile' : 'gl_compatibility';
  return `; Engine configuration file.
; Best edited using Godot 4.3+ Editor or INFRA Godot Engine.

config_version=5

[application]

config/name="${safeName}"
run/main_scene="res://scenes/Main.tscn"
config/features=PackedStringArray("4.3", "${is3d ? 'Mobile' : 'GL Compatibility'}")

[autoload]

SignalBus="*res://scripts/SignalBus.gd"

[display]

window/size/viewport_width=1280
window/size/viewport_height=720
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"

[input]

move_left={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":65,"key_label":0,"unicode":97,"location":0,"echo":false,"script":null), Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":4194319,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)]
}
move_right={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":68,"key_label":0,"unicode":100,"location":0,"echo":false,"script":null), Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":4194321,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)]
}
move_up={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":87,"key_label":0,"unicode":119,"location":0,"echo":false,"script":null)]
}
move_down={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":83,"key_label":0,"unicode":115,"location":0,"echo":false,"script":null)]
}
jump={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":32,"key_label":0,"unicode":32,"location":0,"echo":false,"script":null)]
}
attack={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":74,"key_label":0,"unicode":106,"location":0,"echo":false,"script":null)]
}
pause={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":4194305,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)]
}

[rendering]

renderer/rendering_method="${renderer}"
renderer/rendering_method.mobile="gl_compatibility"
`;
}

function buildPlayerTscn(is3d: boolean): string {
  if (is3d) {
    return `[gd_scene load_steps=3 format=3]

[ext_resource type="Script" path="res://scripts/PlayerController.gd" id="1_player"]

[sub_resource type="CapsuleShape3D" id="CapsuleShape3D_body"]
radius = 0.4
height = 1.8

[node name="Player" type="CharacterBody3D" groups=["player"]]
script = ExtResource("1_player")

[node name="CollisionShape3D" type="CollisionShape3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.9, 0)
shape = SubResource("CapsuleShape3D_body")

[node name="Head" type="Node3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1.55, 0)

[node name="Camera3D" type="Camera3D" parent="Head"]
current = true
`;
  }

  return `[gd_scene load_steps=3 format=3]

[ext_resource type="Script" path="res://scripts/PlayerController.gd" id="1_player"]

[sub_resource type="RectangleShape2D" id="RectangleShape2D_body"]
size = Vector2(36, 56)

[node name="Player" type="CharacterBody2D" groups=["player"]]
script = ExtResource("1_player")

[node name="CollisionShape2D" type="CollisionShape2D" parent="."]
shape = SubResource("RectangleShape2D_body")

[node name="Visual" type="Node2D" parent="."]

[node name="PlaceholderRect" type="ColorRect" parent="Visual"]
offset_left = -18.0
offset_top = -28.0
offset_right = 18.0
offset_bottom = 28.0
color = Color(0.24, 0.72, 0.96, 1)

[node name="Camera2D" type="Camera2D" parent="."]
position_smoothing_enabled = true
`;
}

function buildHudTscn(includeMobile: boolean): string {
  return `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://scripts/HUD.gd" id="1_hud"]

[node name="HUD" type="CanvasLayer"]
process_mode = 3
script = ExtResource("1_hud")
show_mobile_controls = ${includeMobile ? 'true' : 'false'}

[node name="TopBar" type="HBoxContainer" parent="."]
offset_left = 20.0
offset_top = 16.0
offset_right = 460.0
offset_bottom = 52.0

[node name="HealthBar" type="ProgressBar" parent="TopBar"]
custom_minimum_size = Vector2(220, 24)
layout_mode = 2
value = 100.0

[node name="ScoreLabel" type="Label" parent="TopBar"]
layout_mode = 2
text = "SCORE: 0"

[node name="PausePanel" type="Panel" parent="."]
visible = false
offset_left = 480.0
offset_top = 240.0
offset_right = 800.0
offset_bottom = 440.0

[node name="PauseTitle" type="Label" parent="PausePanel"]
offset_left = 96.0
offset_top = 72.0
offset_right = 220.0
offset_bottom = 104.0
text = "PAUSED"

[node name="MobileControls" type="Control" parent="."]
visible = ${includeMobile ? 'true' : 'false'}
offset_right = 1280.0
offset_bottom = 720.0
mouse_filter = 2

[node name="BtnLeft" type="Button" parent="MobileControls"]
offset_left = 36.0
offset_top = 560.0
offset_right = 116.0
offset_bottom = 640.0
text = "<"

[node name="BtnRight" type="Button" parent="MobileControls"]
offset_left = 136.0
offset_top = 560.0
offset_right = 216.0
offset_bottom = 640.0
text = ">"

[node name="BtnJump" type="Button" parent="MobileControls"]
offset_left = 1120.0
offset_top = 560.0
offset_right = 1220.0
offset_bottom = 640.0
text = "JUMP"

[connection signal="button_down" from="MobileControls/BtnLeft" to="." method="_on_btn_left_down"]
[connection signal="button_up" from="MobileControls/BtnLeft" to="." method="_on_btn_left_up"]
[connection signal="button_down" from="MobileControls/BtnRight" to="." method="_on_btn_right_down"]
[connection signal="button_up" from="MobileControls/BtnRight" to="." method="_on_btn_right_up"]
[connection signal="button_down" from="MobileControls/BtnJump" to="." method="_on_btn_jump_down"]
[connection signal="button_up" from="MobileControls/BtnJump" to="." method="_on_btn_jump_up"]
`;
}

function buildMainTscn(is3d: boolean, includeEnemyAi: boolean): string {
  if (is3d) {
    return `[gd_scene load_steps=6 format=3]

[ext_resource type="PackedScene" path="res://scenes/Player.tscn" id="1_player_scene"]
[ext_resource type="PackedScene" path="res://scenes/HUD.tscn" id="2_hud_scene"]
${includeEnemyAi ? '[ext_resource type="Script" path="res://scripts/EnemyAI.gd" id="3_enemy_ai"]\n' : ''}
[sub_resource type="BoxShape3D" id="BoxShape3D_floor"]
size = Vector3(40, 1, 40)

[sub_resource type="BoxMesh" id="BoxMesh_floor"]
size = Vector3(40, 1, 40)

[node name="Main" type="Node3D"]

[node name="DirectionalLight3D" type="DirectionalLight3D" parent="."]
transform = Transform3D(0.866, -0.353, 0.353, 0, 0.707, 0.707, -0.5, -0.612, 0.612, 0, 12, 0)
shadow_enabled = true

[node name="Floor" type="StaticBody3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -0.5, 0)

[node name="CollisionShape3D" type="CollisionShape3D" parent="Floor"]
shape = SubResource("BoxShape3D_floor")

[node name="MeshInstance3D" type="MeshInstance3D" parent="Floor"]
mesh = SubResource("BoxMesh_floor")

[node name="Player" parent="." instance=ExtResource("1_player_scene")]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0)

[node name="HUD" parent="." instance=ExtResource("2_hud_scene")]
`;
  }

  return `[gd_scene load_steps=${includeEnemyAi ? 6 : 5} format=3]

[ext_resource type="PackedScene" path="res://scenes/Player.tscn" id="1_player_scene"]
[ext_resource type="PackedScene" path="res://scenes/HUD.tscn" id="2_hud_scene"]
${includeEnemyAi ? '[ext_resource type="Script" path="res://scripts/EnemyAI.gd" id="3_enemy_ai"]\n' : ''}
[sub_resource type="RectangleShape2D" id="RectangleShape2D_ground"]
size = Vector2(2000, 64)

[sub_resource type="RectangleShape2D" id="RectangleShape2D_enemy"]
size = Vector2(32, 48)

[node name="Main" type="Node2D"]

[node name="Ground" type="StaticBody2D" parent="."]
position = Vector2(640, 620)

[node name="CollisionShape2D" type="CollisionShape2D" parent="Ground"]
shape = SubResource("RectangleShape2D_ground")

[node name="GroundRect" type="ColorRect" parent="Ground"]
offset_left = -1000.0
offset_top = -32.0
offset_right = 1000.0
offset_bottom = 32.0
color = Color(0.18, 0.22, 0.28, 1)

[node name="Player" parent="." instance=ExtResource("1_player_scene")]
position = Vector2(280, 500)

[node name="HUD" parent="." instance=ExtResource("2_hud_scene")]
${
  includeEnemyAi
    ? `
[node name="Enemy" type="CharacterBody2D" parent="."]
position = Vector2(760, 520)
script = ExtResource("3_enemy_ai")

[node name="CollisionShape2D" type="CollisionShape2D" parent="Enemy"]
shape = SubResource("RectangleShape2D_enemy")
`
    : ''
}`;
}

function buildExportPresetsCfg(projectName: string): string {
  const pkg = sanitizePackageSuffix(projectName);
  const title = sanitizeProjectTitle(projectName);
  return `[preset.0]

name="Android"
platform="Android"
runnable=true
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter=""
export_path="build/${pkg}.apk"
script_export_mode=2

[preset.0.options]

gradle_build/use_gradle_build=false
version/code=1
version/name="1.0.0"
package/unique_name="com.infra.godot.${pkg}"
package/name="${title}"
permissions/internet=true
`;
}

export function buildGodotProjectFiles(options: GodotProjectBuildOptions): {
  projectName: string;
  genre: GodotGenre;
  godotVersion: string;
  files: GodotProjectFile[];
} {
  const projectName = sanitizeProjectTitle(options.projectName);
  const genre: GodotGenre = options.genre || 'platformer_2d';
  const is3d = genre === 'fps_3d';
  const includeMobileControls = Boolean(options.includeMobileControls || genre === 'mobile_arcade_2d');
  const includeEnemyAi = options.includeEnemyAi !== false;
  const includeMultiplayer = Boolean(options.includeMultiplayer);

  let playerScript = buildPlatformerPlayerGd();
  if (genre === 'topdown_action_2d' || genre === 'mobile_arcade_2d') {
    playerScript = buildTopDownPlayerGd();
  } else if (genre === 'fps_3d') {
    playerScript = buildFps3DPlayerGd();
  }

  const files: GodotProjectFile[] = [
    { path: 'project.godot', content: buildProjectGodot(projectName, is3d) },
    { path: 'export_presets.cfg', content: buildExportPresetsCfg(projectName) },
    { path: 'scripts/SignalBus.gd', content: buildSignalBusGd() },
    { path: 'scripts/PlayerController.gd', content: playerScript },
    { path: 'scripts/HUD.gd', content: buildHudGd(includeMobileControls) },
    { path: 'scenes/Player.tscn', content: buildPlayerTscn(is3d) },
    { path: 'scenes/HUD.tscn', content: buildHudTscn(includeMobileControls) },
    { path: 'scenes/Main.tscn', content: buildMainTscn(is3d, includeEnemyAi) },
  ];

  if (includeEnemyAi) {
    files.push({ path: 'scripts/EnemyAI.gd', content: buildEnemyAiGd(is3d) });
  }
  if (includeMultiplayer) {
    files.push({ path: 'scripts/MultiplayerManager.gd', content: buildMultiplayerManagerGd() });
  }

  files.push({
    path: 'README_GODOT.md',
    content: `# ${projectName} (Godot 4.3+)\n\n- **Genre Template**: \`${genre}\`\n- **Main Scene**: \`res://scenes/Main.tscn\`\n- **Autoloads**: \`SignalBus\` (\`res://scripts/SignalBus.gd\`)\n- **Mobile Controls**: ${includeMobileControls ? 'Enabled' : 'Auto on mobile devices'}\n- **Multiplayer Template**: ${includeMultiplayer ? 'Included (scripts/MultiplayerManager.gd)' : 'Disabled'}\n\nOpen this folder in Godot 4.3+ and press F5 to play.\n`,
  });

  return {
    projectName,
    genre,
    godotVersion: '4.3',
    files,
  };
}

export function validateGodotFilesStatic(files: GodotProjectFile[]): {
  ok: boolean;
  errors: GodotValidationIssue[];
  warnings: GodotValidationIssue[];
} {
  const errors: GodotValidationIssue[] = [];
  const warnings: GodotValidationIssue[] = [];

  const fileMap = new Map<string, string>();
  for (const f of files) {
    fileMap.set(f.path.replace(/\\/g, '/').replace(/^\/+/, ''), f.content);
  }

  const projectCfg = fileMap.get('project.godot');
  if (projectCfg === undefined) {
    errors.push({
      file: 'project.godot',
      severity: 'error',
      code: 'GODOT_MISSING_PROJECT_CFG',
      message: 'Missing root project.godot configuration file.',
    });
  } else {
    if (!/config_version=5/.test(projectCfg)) {
      errors.push({
        file: 'project.godot',
        severity: 'error',
        code: 'GODOT_VERSION_MISMATCH',
        message: 'project.godot must declare config_version=5 for Godot 4.x compatibility.',
      });
    }
    const mainSceneMatch = /run\/main_scene="res:\/\/([^"]+)"/.exec(projectCfg);
    if (!mainSceneMatch) {
      warnings.push({
        file: 'project.godot',
        severity: 'warning',
        code: 'GODOT_NO_MAIN_SCENE',
        message: 'project.godot does not define run/main_scene.',
      });
    } else if (!fileMap.has(mainSceneMatch[1])) {
      errors.push({
        file: 'project.godot',
        severity: 'error',
        code: 'GODOT_MISSING_MAIN_SCENE',
        message: `Main scene "res://${mainSceneMatch[1]}" referenced by project.godot does not exist.`,
      });
    }
  }

  for (const [relPath, content] of fileMap.entries()) {
    if (relPath.endsWith('.tscn')) {
      if (!/\[gd_scene[^\]]*format=3\]/.test(content)) {
        errors.push({
          file: relPath,
          line: 1,
          severity: 'error',
          code: 'TSCN_FORMAT_ERROR',
          message: 'Scene must use Godot 4 format=3 header ([gd_scene ... format=3]).',
        });
      }
      const extIds = new Set<string>();
      for (const m of content.matchAll(/\[ext_resource\b[^\]]*id="([^"]+)"[^\]]*\]/g)) {
        extIds.add(m[1]);
      }
      for (const m of content.matchAll(/\[ext_resource\b[^\]]*path="res:\/\/([^"]+)"[^\]]*\]/g)) {
        if (!fileMap.has(m[1])) {
          errors.push({
            file: relPath,
            severity: 'error',
            code: 'TSCN_BROKEN_EXT_RESOURCE',
            message: `Scene references missing res://${m[1]}.`,
          });
        }
      }
      for (const m of content.matchAll(/ExtResource\("([^"]+)"\)/g)) {
        if (!extIds.has(m[1])) {
          errors.push({
            file: relPath,
            severity: 'error',
            code: 'TSCN_UNDECLARED_EXT_ID',
            message: `ExtResource("${m[1]}") does not match any [ext_resource] id in ${relPath}.`,
          });
        }
      }
      const subIds = new Set<string>();
      for (const m of content.matchAll(/\[sub_resource\b[^\]]*id="([^"]+)"[^\]]*\]/g)) {
        subIds.add(m[1]);
      }
      for (const m of content.matchAll(/SubResource\("([^"]+)"\)/g)) {
        if (!subIds.has(m[1])) {
          errors.push({
            file: relPath,
            severity: 'error',
            code: 'TSCN_UNDECLARED_SUB_ID',
            message: `SubResource("${m[1]}") does not match any [sub_resource] id in ${relPath}.`,
          });
        }
      }
    }

    if (relPath.endsWith('.gd')) {
      const lines = content.split(/\r?\n/);
      let hasExtends = false;
      let braceDepth = 0;
      let parenDepth = 0;
      let sawTabs = false;
      let sawSpaces = false;

      lines.forEach((rawLine, idx) => {
        const lineNo = idx + 1;
        const codePart = rawLine.replace(/#.*$/, '');
        if (/^\s*extends\s+\w+/.test(codePart)) hasExtends = true;
        if (/^\t+/.test(rawLine)) sawTabs = true;
        else if (/^ {2,}\S/.test(rawLine)) sawSpaces = true;

        if (/\bKinematicBody2D\b|\bKinematicBody3D\b|\bSpatial\b/.test(codePart)) {
          errors.push({
            file: relPath,
            line: lineNo,
            severity: 'error',
            code: 'GDSCRIPT3_NODE_TYPE',
            message: 'Godot 3 node type (KinematicBody2D/3D or Spatial) detected; use CharacterBody2D/3D or Node3D in Godot 4.',
          });
        }
        if (/^\s*(?:export\s+var|onready\s+var)\b/.test(codePart)) {
          errors.push({
            file: relPath,
            line: lineNo,
            severity: 'error',
            code: 'GDSCRIPT3_ANNOTATION',
            message: 'Godot 3 syntax "export var"/"onready var" detected; use "@export var" / "@onready var" in Godot 4.',
          });
        }
        if (/\.move_and_slide\s*\([^)\s]/.test(codePart) || /^\s*move_and_slide\s*\([^)\s]/.test(codePart)) {
          errors.push({
            file: relPath,
            line: lineNo,
            severity: 'error',
            code: 'GDSCRIPT3_MOVE_AND_SLIDE',
            message: 'Godot 4 CharacterBody move_and_slide() takes zero arguments (assign velocity property instead).',
          });
        }
        if (/\byield\s*\(/.test(codePart)) {
          errors.push({
            file: relPath,
            line: lineNo,
            severity: 'error',
            code: 'GDSCRIPT3_YIELD',
            message: 'Godot 3 yield() detected; use "await" in Godot 4.',
          });
        }

        // Count brackets outside simple quoted strings
        const strippedStrings = codePart.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
        for (const ch of strippedStrings) {
          if (ch === '(') parenDepth += 1;
          else if (ch === ')') parenDepth -= 1;
          else if (ch === '[') braceDepth += 1;
          else if (ch === ']') braceDepth -= 1;
        }
      });

      if (!hasExtends) {
        warnings.push({
          file: relPath,
          line: 1,
          severity: 'warning',
          code: 'GDSCRIPT_NO_EXTENDS',
          message: 'GDScript file is missing an explicit "extends" declaration.',
        });
      }
      if (sawTabs && sawSpaces) {
        warnings.push({
          file: relPath,
          severity: 'warning',
          code: 'GDSCRIPT_MIXED_INDENT',
          message: 'Mixed tabs and spaces indentation detected; standardize indentation to tabs for Godot.',
        });
      }
      if (parenDepth !== 0 || braceDepth !== 0) {
        errors.push({
          file: relPath,
          severity: 'error',
          code: 'GDSCRIPT_UNBALANCED_DELIMITERS',
          message: `Unbalanced parentheses (${parenDepth}) or brackets (${braceDepth}) in ${relPath}.`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

async function detectGodotBinary(): Promise<string | null> {
  const configured = process.env.GODOT_BIN?.trim();
  if (configured) {
    if (fs.existsSync(configured)) return configured;
    try {
      const { stdout } = await execFileAsync('which', [configured], {
        timeout: 1500,
        env: buildSanitizedChildEnv(),
      });
      const resolved = String(stdout || '').trim();
      if (resolved) return resolved;
    } catch {}
  }
  for (const candidate of ['godot4', 'godot']) {
    try {
      const { stdout } = await execFileAsync('which', [candidate], {
        timeout: 1500,
        env: buildSanitizedChildEnv(),
      });
      const resolved = String(stdout || '').trim();
      if (resolved) return resolved;
    } catch {}
  }
  return null;
}

export async function validateGodotWorkspaceProject(
  uid: string,
  workspaceId: string = 'default'
): Promise<GodotValidationReport> {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const allEntries = listWorkspaceFiles(uid, workspaceId).filter(
    (e) => !e.isDirectory && /\.(godot|tscn|tres|gd|cfg)$/i.test(e.path) && e.size < 512 * 1024
  );

  const files: GodotProjectFile[] = [];
  for (const entry of allEntries) {
    try {
      const full = resolveSafeWorkspacePath(uid, workspaceId, entry.path);
      files.push({
        path: entry.path,
        content: fs.readFileSync(full, 'utf-8'),
      });
    } catch {}
  }

  const staticRes = validateGodotFilesStatic(files);
  const godotBin = await detectGodotBinary();
  let nativeChecked = false;
  let nativeOutput: string | undefined;
  let nativeOk = true;

  if (godotBin && files.some((f) => f.path === 'project.godot')) {
    try {
      const { stdout, stderr } = await execFileAsync(
        godotBin,
        ['--headless', '--path', wsRoot, '--quit'],
        {
          timeout: 8000,
          maxBuffer: 512 * 1024,
          env: buildSanitizedChildEnv(),
        }
      );
      nativeChecked = true;
      nativeOutput = redactSecrets(`${stdout || ''}\n${stderr || ''}`.trim()).slice(0, 2000);
    } catch (err: any) {
      nativeChecked = true;
      nativeOk = false;
      nativeOutput = redactSecrets(String(err?.stderr || err?.stdout || err?.message || 'Godot headless check failed')).slice(0, 2000);
      staticRes.errors.push({
        file: 'project.godot',
        severity: 'error',
        code: 'GODOT_NATIVE_CHECK_FAILED',
        message: nativeOutput,
      });
    }
  }

  return {
    ok: staticRes.ok && nativeOk,
    godotVersionTarget: '4.3',
    checkedFiles: files.length,
    errors: staticRes.errors,
    warnings: staticRes.warnings,
    nativeGodotBinaryFound: Boolean(godotBin),
    nativeGodotChecked: nativeChecked,
    nativeGodotOutput: nativeOutput,
  };
}

export async function scaffoldGodotProjectToWorkspace(params: {
  uid: string;
  workspaceId?: string;
  projectName: string;
  genre?: GodotGenre;
  includeMultiplayer?: boolean;
  includeMobileControls?: boolean;
  includeEnemyAi?: boolean;
  approved?: boolean;
}): Promise<{
  ok: boolean;
  workspaceId: string;
  projectName: string;
  genre: GodotGenre;
  godotVersion: string;
  snapshotId?: string;
  writtenFiles: Array<{ path: string; size: number }>;
  validation: GodotValidationReport;
}> {
  const workspaceId = params.workspaceId || 'default';
  const perm = checkOperationPermission(params.uid, 'file_creation', {
    workspaceId,
    approved: params.approved,
  });
  if (!perm.allowed) {
    throw new Error(perm.reason || 'File creation permission denied.');
  }

  const built = buildGodotProjectFiles({
    projectName: params.projectName,
    genre: params.genre,
    includeMultiplayer: params.includeMultiplayer,
    includeMobileControls: params.includeMobileControls,
    includeEnemyAi: params.includeEnemyAi,
  });

  let snapshotId: string | undefined;
  try {
    const snap = await createPreEditSnapshot({
      uid: params.uid,
      workspaceId,
      reason: `Before Godot 4 scaffold (${built.projectName})`,
    });
    snapshotId = snap.id;
  } catch {}

  const writtenFiles: Array<{ path: string; size: number }> = [];
  for (const f of built.files) {
    const saved = saveWorkspaceFile(params.uid, workspaceId, f.path, f.content);
    writtenFiles.push({ path: saved.path, size: saved.size });
  }

  const validation = await validateGodotWorkspaceProject(params.uid, workspaceId);

  await infraEventBus.publish({
    domain: 'agent.workflow',
    eventType: 'godot.project.scaffolded',
    uid: params.uid,
    workspaceId,
    payload: {
      projectName: built.projectName,
      genre: built.genre,
      fileCount: writtenFiles.length,
      validationOk: validation.ok,
    },
  });

  return {
    ok: validation.ok,
    workspaceId,
    projectName: built.projectName,
    genre: built.genre,
    godotVersion: built.godotVersion,
    snapshotId,
    writtenFiles,
    validation,
  };
}

export interface GodotProjectInspection {
  ok: boolean;
  workspaceId: string;
  hasProjectGodot: boolean;
  godotVersionTarget: string;
  configVersion: number | null;
  projectName: string | null;
  mainScene: string | null;
  features: string[];
  autoloads: Record<string, string>;
  inputActions: string[];
  hasAndroidExportPreset: boolean;
  counts: {
    totalFiles: number;
    scripts: number;
    scenes: number;
    resources: number;
    shaders: number;
    assets: number;
  };
  files: {
    scripts: string[];
    scenes: string[];
    resources: string[];
    shaders: string[];
    assets: string[];
    config: string[];
  };
  brokenReferences: Array<{ file: string; target: string; line?: number }>;
  nativeGodotBinaryFound: boolean;
}

interface IniSection {
  name: string; // '' for top-level before first [section]
  lines: string[];
}

function parseGodotIniBlocks(raw: string): IniSection[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const sections: IniSection[] = [{ name: '', lines: [] }];
  for (const line of lines) {
    const headerMatch = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (headerMatch) {
      sections.push({ name: headerMatch[1].trim(), lines: [] });
    } else {
      sections[sections.length - 1].lines.push(line);
    }
  }
  return sections;
}

function setKeyInIniSection(section: IniSection, key: string, valueLiteral: string): void {
  const keyPrefix = `${key}=`;
  const keyRe = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);
  const idx = section.lines.findIndex((l) => keyRe.test(l));
  if (idx === -1) {
    section.lines.push(`${keyPrefix}${valueLiteral}`);
    return;
  }

  // Handle multi-line block values such as { ... } in [input]
  let endIdx = idx;
  const firstVal = section.lines[idx].slice(section.lines[idx].indexOf('=') + 1);
  let braceDepth = (firstVal.match(/\{/g) || []).length - (firstVal.match(/\}/g) || []).length;
  while (braceDepth > 0 && endIdx + 1 < section.lines.length) {
    endIdx += 1;
    const nextLine = section.lines[endIdx];
    braceDepth += (nextLine.match(/\{/g) || []).length - (nextLine.match(/\}/g) || []).length;
  }

  section.lines.splice(idx, endIdx - idx + 1, `${keyPrefix}${valueLiteral}`);
}

function serializeGodotIniBlocks(sections: IniSection[]): string {
  const chunks: string[] = [];
  for (const sec of sections) {
    const trimmedLines = [...sec.lines];
    while (trimmedLines.length > 0 && trimmedLines[trimmedLines.length - 1] === '') {
      trimmedLines.pop();
    }
    if (sec.name === '') {
      if (trimmedLines.length > 0) chunks.push(trimmedLines.join('\n'));
    } else {
      chunks.push([`[${sec.name}]`, ...trimmedLines].join('\n'));
    }
  }
  return chunks.join('\n\n') + '\n';
}

function extractIniKeyMap(sectionLines: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of sectionLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = line.slice(0, eqIdx).trim();
    const v = line.slice(eqIdx + 1).trim();
    if (k && /^[A-Za-z0-9_./:-]+$/.test(k)) {
      out[k] = v;
    }
  }
  return out;
}

function unquoteGodotString(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(/^"(.*)"$/);
  return m ? m[1] : raw.trim();
}

export async function inspectGodotWorkspaceProject(
  uid: string,
  workspaceId: string = 'default'
): Promise<GodotProjectInspection> {
  const allEntries = listWorkspaceFiles(uid, workspaceId).filter((e) => !e.isDirectory);
  const exactFileSet = new Set(allEntries.map((e) => e.path));

  const scripts: string[] = [];
  const scenes: string[] = [];
  const resources: string[] = [];
  const shaders: string[] = [];
  const assets: string[] = [];
  const config: string[] = [];

  for (const entry of allEntries) {
    const p = entry.path;
    if (/\.gd$/i.test(p)) scripts.push(p);
    else if (/\.tscn$/i.test(p)) scenes.push(p);
    else if (/\.tres$/i.test(p)) resources.push(p);
    else if (/\.(gdshader|shader)$/i.test(p)) shaders.push(p);
    else if (/\.(png|jpe?g|webp|svg|glb|gltf|obj|fbx|blend|ogg|wav|mp3|ttf|otf)$/i.test(p)) assets.push(p);
    else if (p === 'project.godot' || p === 'export_presets.cfg' || /\.cfg$/i.test(p)) config.push(p);
  }

  let hasProjectGodot = false;
  let configVersion: number | null = null;
  let projectName: string | null = null;
  let mainScene: string | null = null;
  let features: string[] = [];
  const autoloads: Record<string, string> = {};
  const inputActions: string[] = [];

  if (exactFileSet.has('project.godot')) {
    hasProjectGodot = true;
    const full = resolveSafeWorkspacePath(uid, workspaceId, 'project.godot');
    const raw = fs.readFileSync(full, 'utf-8');
    const sections = parseGodotIniBlocks(raw);
    const rootMap = extractIniKeyMap(sections.find((s) => s.name === '')?.lines || []);
    if (rootMap.config_version) {
      const parsedVer = Number(rootMap.config_version);
      if (Number.isFinite(parsedVer)) configVersion = parsedVer;
    }

    const appMap = extractIniKeyMap(sections.find((s) => s.name === 'application')?.lines || []);
    projectName = unquoteGodotString(appMap['config/name']);
    mainScene = unquoteGodotString(appMap['run/main_scene']);
    if (appMap['config/features']) {
      features = Array.from(appMap['config/features'].matchAll(/"([^"]+)"/g)).map((m) => m[1]);
    }

    const autoMap = extractIniKeyMap(sections.find((s) => s.name === 'autoload')?.lines || []);
    for (const [k, v] of Object.entries(autoMap)) {
      const clean = unquoteGodotString(v);
      if (clean) autoloads[k] = clean;
    }

    const inputSec = sections.find((s) => s.name === 'input');
    if (inputSec) {
      const inputMap = extractIniKeyMap(inputSec.lines);
      inputActions.push(...Object.keys(inputMap));
    }
  }

  let hasAndroidExportPreset = false;
  if (exactFileSet.has('export_presets.cfg')) {
    try {
      const fullCfg = resolveSafeWorkspacePath(uid, workspaceId, 'export_presets.cfg');
      const cfgRaw = fs.readFileSync(fullCfg, 'utf-8');
      hasAndroidExportPreset = /platform\s*=\s*"Android"/i.test(cfgRaw);
    } catch {}
  }

  const brokenReferences: Array<{ file: string; target: string; line?: number }> = [];
  for (const relPath of [...scenes, ...resources, ...scripts]) {
    try {
      const full = resolveSafeWorkspacePath(uid, workspaceId, relPath);
      const content = fs.readFileSync(full, 'utf-8');
      const lines = content.split(/\r?\n/);
      lines.forEach((lineText, idx) => {
        for (const m of lineText.matchAll(/res:\/\/([^"'\s\)]+)/g)) {
          const target = m[1];
          if (!exactFileSet.has(target)) {
            brokenReferences.push({ file: relPath, target, line: idx + 1 });
          }
        }
      });
    } catch {}
  }

  const nativeGodotBinaryFound = Boolean(await detectGodotBinary());

  return {
    ok: hasProjectGodot && brokenReferences.length === 0,
    workspaceId,
    hasProjectGodot,
    godotVersionTarget: features[0] || '4.3',
    configVersion,
    projectName,
    mainScene,
    features,
    autoloads,
    inputActions,
    hasAndroidExportPreset,
    counts: {
      totalFiles: allEntries.length,
      scripts: scripts.length,
      scenes: scenes.length,
      resources: resources.length,
      shaders: shaders.length,
      assets: assets.length,
    },
    files: { scripts, scenes, resources, shaders, assets, config },
    brokenReferences,
    nativeGodotBinaryFound,
  };
}

function buildGodotKeyInputLiteral(keycode: string, physicalKeycode?: number): string {
  const cleanKey = keycode.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '') || 'SPACE';
  const code = physicalKeycode ?? (cleanKey.length === 1 ? cleanKey.charCodeAt(0) : 32);
  return `{
"deadzone": 0.5,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":${code},"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}`;
}

export async function updateGodotProjectConfig(params: {
  uid: string;
  workspaceId?: string;
  projectName?: string;
  mainScene?: string;
  settings?: Record<string, Record<string, string | number | boolean>>;
  autoloads?: Record<string, string>;
  inputActions?: Array<{ name: string; keycode?: string; physicalKeycode?: number }>;
  androidExport?: {
    packageName?: string;
    appName?: string;
    minSdk?: number;
    targetSdk?: number;
  };
  approved?: boolean;
}): Promise<{
  ok: boolean;
  workspaceId: string;
  snapshotId?: string;
  updatedFiles: string[];
  inspection: GodotProjectInspection;
  validation: GodotValidationReport;
}> {
  const workspaceId = params.workspaceId || 'default';
  const perm = checkOperationPermission(params.uid, 'file_modification', {
    workspaceId,
    relativePath: 'project.godot',
    approved: params.approved,
  });
  if (!perm.allowed) {
    throw new Error(perm.reason || 'File modification permission denied for project.godot.');
  }

  let snapshotId: string | undefined;
  try {
    const snap = await createPreEditSnapshot({
      uid: params.uid,
      workspaceId,
      reason: 'Before Godot 4 config update',
    });
    snapshotId = snap.id;
  } catch {}

  let existingRaw = `; Godot 4 Project Configuration\nconfig_version=5\n\n[application]\nconfig/name="INFRA Godot Game"\nconfig/features=PackedStringArray("4.3", "Forward Plus")\n`;
  try {
    const full = resolveSafeWorkspacePath(params.uid, workspaceId, 'project.godot');
    if (fs.existsSync(full)) {
      existingRaw = fs.readFileSync(full, 'utf-8');
    }
  } catch {}

  const sections = parseGodotIniBlocks(existingRaw);
  const ensureSection = (secName: string): IniSection => {
    let sec = sections.find((s) => s.name === secName);
    if (!sec) {
      sec = { name: secName, lines: [] };
      sections.push(sec);
    }
    return sec;
  };

  if (params.projectName) {
    const appSec = ensureSection('application');
    setKeyInIniSection(appSec, 'config/name', `"${sanitizeProjectTitle(params.projectName)}"`);
  }
  if (params.mainScene) {
    const normScene = params.mainScene.startsWith('res://') ? params.mainScene : `res://${params.mainScene.replace(/^\/+/, '')}`;
    const appSec = ensureSection('application');
    setKeyInIniSection(appSec, 'run/main_scene', `"${normScene}"`);
  }

  if (params.autoloads) {
    const autoSec = ensureSection('autoload');
    for (const [alias, rawPath] of Object.entries(params.autoloads)) {
      const cleanAlias = alias.trim();
      if (!cleanAlias) continue;
      let normalized = rawPath.trim();
      if (!normalized.startsWith('*res://')) {
        normalized = normalized.startsWith('res://') ? `*${normalized}` : `*res://${normalized.replace(/^\/+/, '')}`;
      }
      setKeyInIniSection(autoSec, cleanAlias, `"${normalized}"`);
    }
  }

  if (params.inputActions && params.inputActions.length > 0) {
    const inputSec = ensureSection('input');
    for (const action of params.inputActions) {
      const cleanName = (action.name || '').trim();
      if (!cleanName) continue;
      setKeyInIniSection(inputSec, cleanName, buildGodotKeyInputLiteral(action.keycode || 'SPACE', action.physicalKeycode));
    }
  }

  if (params.settings) {
    for (const [sectionName, kvMap] of Object.entries(params.settings)) {
      const sec = ensureSection(sectionName.trim());
      for (const [k, v] of Object.entries(kvMap)) {
        let literal: string;
        if (typeof v === 'string') {
          const t = v.trim();
          literal =
            t.startsWith('"') ||
            t.startsWith('Packed') ||
            t.startsWith('Vector') ||
            t.startsWith('Color') ||
            /^(true|false|-?\d+(\.\d+)?)$/.test(t)
              ? t
              : `"${t.replace(/"/g, '')}"`;
        } else {
          literal = String(v);
        }
        setKeyInIniSection(sec, k.trim(), literal);
      }
    }
  }

  const nextProjectGodot = serializeGodotIniBlocks(sections);
  saveWorkspaceFile(params.uid, workspaceId, 'project.godot', nextProjectGodot);
  const updatedFiles = ['project.godot'];

  if (params.androidExport) {
    const pkg = (params.androidExport.packageName || 'com.infra.godotgame').replace(/[^a-zA-Z0-9._]/g, '');
    const appName = sanitizeProjectTitle(params.androidExport.appName || params.projectName || 'INFRA Godot Game');
    const minSdk = params.androidExport.minSdk ?? 24;
    const targetSdk = params.androidExport.targetSdk ?? 34;
    const presetRaw = `[preset.0]

name="Android"
platform="Android"
runnable=true
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter=""
export_path="build/android/game.apk"

[preset.0.options]

package/unique_name="${pkg}"
package/name="${appName}"
version/code=1
version/name="1.0.0"
gradle_build/use_gradle_build=true
gradle_build/min_sdk=${minSdk}
gradle_build/target_sdk=${targetSdk}
permissions/internet=true
`;
    saveWorkspaceFile(params.uid, workspaceId, 'export_presets.cfg', presetRaw);
    updatedFiles.push('export_presets.cfg');
  }

  const inspection = await inspectGodotWorkspaceProject(params.uid, workspaceId);
  const validation = await validateGodotWorkspaceProject(params.uid, workspaceId);

  return {
    ok: validation.ok,
    workspaceId,
    snapshotId,
    updatedFiles,
    inspection,
    validation,
  };
}

export async function repairGodotSceneReferences(params: {
  uid: string;
  workspaceId?: string;
  scenePath?: string;
  dryRun?: boolean;
  approved?: boolean;
}): Promise<{
  ok: boolean;
  workspaceId: string;
  dryRun: boolean;
  snapshotId?: string;
  repaired: Array<{ file: string; oldTarget: string; newTarget: string }>;
  unresolved: Array<{ file: string; target: string }>;
  modifiedFiles: string[];
  validation: GodotValidationReport;
}> {
  const workspaceId = params.workspaceId || 'default';
  const dryRun = Boolean(params.dryRun);

  if (!dryRun) {
    const perm = checkOperationPermission(params.uid, 'file_modification', {
      workspaceId,
      relativePath: params.scenePath,
      approved: params.approved,
    });
    if (!perm.allowed) {
      throw new Error(perm.reason || 'File modification permission denied for Godot scene repair.');
    }
  }

  const allEntries = listWorkspaceFiles(params.uid, workspaceId).filter((e) => !e.isDirectory);
  const exactSet = new Set(allEntries.map((e) => e.path));
  const lowerMap = new Map<string, string>();
  const basenameMap = new Map<string, string[]>();

  for (const e of allEntries) {
    lowerMap.set(e.path.toLowerCase(), e.path);
    const base = path.posix.basename(e.path).toLowerCase();
    const list = basenameMap.get(base) || [];
    list.push(e.path);
    basenameMap.set(base, list);
  }

  const targetFiles = allEntries
    .map((e) => e.path)
    .filter((p) => {
      if (params.scenePath) return p === params.scenePath.replace(/^res:\/\//, '').replace(/^\/+/, '');
      return /\.(tscn|tres|gd|godot)$/i.test(p);
    });

  let snapshotId: string | undefined;
  if (!dryRun && targetFiles.length > 0) {
    try {
      const snap = await createPreEditSnapshot({
        uid: params.uid,
        workspaceId,
        reason: 'Before Godot 4 reference repair',
      });
      snapshotId = snap.id;
    } catch {}
  }

  const repaired: Array<{ file: string; oldTarget: string; newTarget: string }> = [];
  const unresolved: Array<{ file: string; target: string }> = [];
  const modifiedFiles: string[] = [];

  for (const relPath of targetFiles) {
    const full = resolveSafeWorkspacePath(uidOrPath(params.uid), workspaceId, relPath);
    const original = fs.readFileSync(full, 'utf-8');
    let changed = false;

    const updated = original.replace(/res:\/\/([^"'\s\)]+)/g, (fullMatch, resTarget: string) => {
      if (exactSet.has(resTarget)) return fullMatch;

      let candidate = lowerMap.get(resTarget.toLowerCase());
      if (!candidate) {
        const baseMatches = basenameMap.get(path.posix.basename(resTarget).toLowerCase()) || [];
        if (baseMatches.length === 1) {
          candidate = baseMatches[0];
        }
      }

      if (candidate && candidate !== resTarget) {
        repaired.push({ file: relPath, oldTarget: resTarget, newTarget: candidate });
        changed = true;
        return `res://${candidate}`;
      }

      unresolved.push({ file: relPath, target: resTarget });
      return fullMatch;
    });

    if (changed) {
      if (!dryRun) {
        saveWorkspaceFile(params.uid, workspaceId, relPath, updated);
      }
      modifiedFiles.push(relPath);
    }
  }

  const validation = await validateGodotWorkspaceProject(params.uid, workspaceId);

  return {
    ok: unresolved.length === 0 && validation.ok,
    workspaceId,
    dryRun,
    snapshotId,
    repaired,
    unresolved,
    modifiedFiles,
    validation,
  };
}

function uidOrPath(uid: string): string {
  return uid;
}

export async function exportGodotProjectZip(params: {
  uid: string;
  workspaceId?: string;
  projectName?: string;
  isTeen?: boolean;
}): Promise<{ metadata: ZipExportMetadata; buffer: Buffer }> {
  const workspaceId = params.workspaceId || 'default';
  const entries = listWorkspaceFiles(params.uid, workspaceId).filter(
    (f) =>
      !f.isDirectory &&
      f.size < 5 * 1024 * 1024 &&
      !f.path.startsWith('.git/') &&
      !f.path.startsWith('.godot/') &&
      !isSecretArchivePath(f.path)
  );
  if (entries.length === 0) {
    throw new Error('Workspace has no files to export as a Godot project archive.');
  }
  const files: Array<{ path: string; content: Buffer }> = [];
  for (const entry of entries.slice(0, 400)) {
    const full = resolveSafeWorkspacePath(params.uid, workspaceId, entry.path);
    files.push({
      path: entry.path,
      content: fs.readFileSync(full),
    });
  }
  return buildValidatedZipArchive({
    uid: params.uid,
    projectName: params.projectName || `godot-${workspaceId}`,
    files,
    isTeen: Boolean(params.isTeen),
  });
}
