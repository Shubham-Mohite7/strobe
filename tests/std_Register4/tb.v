module tb;
  reg [3:0] d;
  reg w, r;
  wire [3:0] o;
  integer errors;

  std_Register4 dut (
    .D0(d[0]), .D1(d[1]), .D2(d[2]), .D3(d[3]),
    .W(w), .R(r),
    .O0(o[0]), .O1(o[1]), .O2(o[2]), .O3(o[3])
  );

  task check(input [3:0] expected, input [127:0] label);
    begin
      #1;
      if (o !== expected) begin
        errors = errors + 1;
        $display("FAIL %0s: expected %b, got %b", label, expected, o);
      end
    end
  endtask

  initial begin
    errors = 0;
    d = 4'b0000; w = 0; r = 1;
    check(4'b0000, "reset state");

    // Write 1010 while W=1
    d = 4'b1010; w = 1;
    check(4'b1010, "transparent write");

    // Close the latch, then change D: output must hold
    w = 0;
    #1 d = 4'b0101;
    check(4'b1010, "hold after close");

    // Read gate: R=0 forces outputs to 0, value is kept inside
    r = 0;
    check(4'b0000, "read gated off");
    r = 1;
    check(4'b1010, "read gated on, value kept");

    // Reopen: should follow new D
    w = 1;
    check(4'b0101, "reopen follows D");

    // Transparent while open: D changes pass through
    d = 4'b1111;
    check(4'b1111, "transparent follow");

    if (errors == 0) $display("PASS: Register4");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule